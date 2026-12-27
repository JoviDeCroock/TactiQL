/**
 * Summaries of the project's generic functions, asked of their module, and the relations between what a body is given
 * and what it returns.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { ERRORS_OF, IS_REFRESHING, IS_STALE, REFETCH } from '../../schema/codegen.ts';
import { CALL_DEPTH, checkBody, type Called, type EffectKey, type Effects, type LooseRelations, type Relations, type Unresolved } from '../generic-effects.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { builtinCalled, listedKeys, returnedKeyNames, unwrittenParameter } from './sinks.ts';
import { computedNames } from '../places/passed-arguments.ts';
import { declarationOf, primitiveOnly, symbolAt, typeAt } from '../checker-access.ts';
import { skipOuter, textOf } from '../syntax-helpers.ts';
import { calledFlow, calledParts, calledReturn, calledStarts, genericFlow, ownData } from './generic-calls.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { listItemTypes, unionMembers } from './row-types.ts';
import { keyFromAround, onlyFunctionCalled } from './keyed-callbacks.ts';
import { usesOf } from '../argument-sites.ts';
import { structuredEffects } from './structured-data.ts';
import { generatedEntry } from '../operations/executor-calls.ts';
import { shortText } from '../provenance.ts';
import { functionsCalled, mayBeProjectFunction } from '../callbacks/function-values.ts';
import { callbackTypedByOwn, ownTypeParameterAt } from '../owners/parameter-types.ts';
import { isConstName } from '../bindings/assignments.ts';
import { libraryDeclarations } from '../writes/opaque-calls.ts';
import { calleeFunction } from '../spreads/actions.ts';
import { implementationOf } from '../fragment-arguments.ts';
import { looseEffectsOf, loosePlace, looselyTyped } from './loose-places.ts';
import { looseElement } from './loose-uses.ts';

/** The names a step of a generic function's read can be at this call: its literals, or what the call passes for that parameter. */
export function boundKey(mod: ModuleAnalysis, step: EffectKey, call: Ast.CallExpression, fn: FnNode, depth = 0): readonly string[] | undefined {
  if ('names' in step) return step.names;
  if ('returned' in step) return returnedKeyNames(mod, call.arguments[step.returned]);
  if (step.each) return listedKeys(mod, call, fn, step.parameter);
  // The parameter's default, written in the function, where the call gives it nothing: a literal, another parameter
  // (`key: K = first`, what the call passes there), or, optional with none, no field (no read reaches it).
  const parameter = fn.parameters[step.parameter];
  const fallback = (): readonly string[] | undefined => {
    const initializer = parameter?.initializer;
    if (!initializer) return parameter?.questionToken ? [] : undefined;
    const other = unwrittenParameter(mod, fn, initializer);
    if (other !== undefined) return other !== step.parameter && depth < 4 ? boundKey(mod, { parameter: other }, call, fn, depth + 1) : undefined;
    return computedNames(mod, initializer);
  };
  const given = call.arguments[step.parameter];
  if (!given) return fallback();
  const names = computedNames(mod, given);
  if (names) return names;
  // A value that may be `undefined` (`undefined`, `flag ? 'done' : undefined`): its names, and the default for undefined.
  const { TypeFlags } = mod.host.backend.sync;
  const type = typeAt(mod, skipOuter(mod, given));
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
export function genericEffects(mod: ModuleAnalysis, fn: FnNode, index: number, items: boolean, depth: number, called?: Called): Effects | undefined {
  const id = `${keyOf(fn)}:${index}:${items}${called ? `:${called}` : ''}`;
  const known = mod.genericSummaries.get(id);
  // Too deep: said at the function past the depth, and marked so that no summary holding it is kept.
  if (depth > CALL_DEPTH) {
    return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it hands the data on through more functions than the compiler follows', kind: 'unfollowed', capped: true }] };
  }
  // Being walked (a function that calls itself with the data): not followed.
  if (known === null) return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it calls itself with the data', kind: 'unfollowed' }], recursive: fn };
  // A summary kept from a call nearer its own whose chain passes the depth from here (its height) is walked again, as a
  // walk that met none meets it: the function said past the depth is the same whichever call came first and whatever
  // summaries were kept. The summary stays.
  if (known && depth + (known.height ?? 0) <= CALL_DEPTH) return known;
  mod.genericSummaries.set(id, null);
  let height = 0;
  const grew = (each: number) => void (height = Math.max(height, each));
  const inside = called?.startsWith('inside.') ? structuredEffects(mod, fn, index, called.slice('inside.'.length), depth, (isItem) => bodyRelations(mod, fn, depth, isItem, grew), grew) : undefined;
  // The type one item of the data has: the parameter's, or its list's items'. (A function it is given, `make: () => T`:
  // what the function returns, awaited where it returns a promise of it.)
  const parameter = fn.parameters[index];
  const given = parameter ? called ? calledReturn(mod, parameter, called) : withoutNullish(mod, typeAt(mod, parameter)) : undefined;
  const itemId = given && ownData(mod, fn, given)?.item.id;
  const found = called && parameter && !inside ? calledStarts(mod, parameter, items, called) : undefined;
  // (What awaiting the call gives is typed `Awaited<T>`: that type is an item too, or a list of them.)
  const awaitedIds = new Set(called && ['await', 'awaited'].includes(calledParts(mod, called).how) && found ? found.starts.map((start) => {
    const type = withoutNullish(mod, typeAt(mod, start.node));
    return (items ? listItemTypes(mod, type)[0] : type)?.id;
  }) : []);
  const walked = inside ?? checkBody(fn, bodyRelations(mod, fn, depth, (node) => {
    if (itemId === undefined) return false;
    return unionMembers(mod, [typeAt(mod, node)]).some(({ id }) => id === itemId || awaitedIds.has(id));
  },
    grew), { index, items, ...(found ? { starts: found.starts } : {}) });
  const effects = found?.unfollowed.length ? handedMaker(mod, walked, found.unfollowed, items, depth, grew) : walked;
  if (effects.unresolved.some((each) => each.capped)) {
    if (known) mod.genericSummaries.set(id, known);
    else mod.genericSummaries.delete(id);
    return effects;
  }
  const kept = { ...effects, height };
  mod.genericSummaries.set(id, kept);
  return kept;
}

/**
 * The effects of a walk from what a function a function is given returns (see `calledStarts`), with each other use of
 * that function: one handed on whole to a function of the project that takes it the same way (`outer(make)` calling
 * `inner(make)`, which calls `make()`), what that function does with the data, where it only reads it by names and keeps
 * none of it; any other, said (`unfollowed`).
 */
function handedMaker(mod: ModuleAnalysis, walked: Effects, others: readonly Unresolved[], items: boolean, depth: number, grew: (height: number) => void): Effects {
  const k = mod.kind;
  const reads = [...walked.reads];
  const unresolved = [...walked.unresolved];
  for (const other of others) {
    let at: Ast.Node = other.at;
    while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
    const call = at.parent?.kind === k.CallExpression && (at.parent as Ast.CallExpression).expression !== at ? at.parent as Ast.CallExpression : undefined;
    const index = call ? call.arguments.indexOf(at as Ast.Expression) : -1;
    const fn = call && index >= 0 && !call.arguments.some((arg) => arg.kind === k.SpreadElement) ? onlyFunctionCalled(mod, call) : undefined;
    const flow = fn ? calledFlow(mod, fn, index) : undefined;
    const inner = fn && flow && flow.items === items && !calledParts(mod, flow.called).member
      ? fn.getSourceFile().fileName === mod.file ? genericEffects(mod, fn, index, items, depth + 1, flow.called) : mod.host.genericEffectsFor(fn, index, items, depth + 1, flow.called)
      : undefined;
    if (!inner || inner.transfers.length || inner.reads.some((read) => read.path.some((step) => !('names' in step)))) {
      unresolved.push(other);
      continue;
    }
    grew((inner.height ?? 0) + 1);
    reads.push(...inner.reads);
    unresolved.push(...inner.unresolved);
  }
  return { ...walked, reads, unresolved };
}

/**
 * What `checkBody` asks of the analyzer, for a walk of `fn` `depth` calls deep: `isItem` says which values are one item of the
 * data, `grew` hears the height of each function the data is handed on to, `loose` is set for data typed loosely.
 */
export function bodyRelations(mod: ModuleAnalysis, fn: FnNode, depth: number, isItem: (node: Ast.Node) => boolean, grew: (height: number) => void, loose?: LooseRelations): Relations {
  /** Whether what the caller passes for a parameter of `owner` is typed to take the data there by its own type parameter: followed at the caller. */
  const takesOwn = (owner: FnNode, index: number, at: number): boolean => {
    const signatures = mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, owner.parameters[index]!)));
    return signatures.length > 0 && signatures.every((signature) => at < signature.parameters.length && ownTypeParameterAt(mod, owner, mod.facts.parameterType(signature, at)));
  };
  /** What functions of the project do with the data at a parameter typed by a type parameter, or by nothing that names a field: undefined where one is out of sight, or its type says what it reads. */
  const effectsIn = (fns: readonly FnNode[], at: number, list: boolean): Effects | undefined => {
    const all: Effects[] = [];
    for (const fn of fns) {
      if (!fn.body || isExternalPath(fn.getSourceFile().fileName)) return undefined;
      const flow = genericFlow(mod, fn, at);
      const place = !flow && loosePlace(mod, fn, at, list);
      if (!place && (!flow || flow.items !== list)) return undefined;
      const effects = place ? looseEffectsOf(mod, fn, at, [], list, depth + 1)
        : fn.getSourceFile().fileName === mod.file ? genericEffects(mod, fn, at, list, depth + 1) : mod.host.genericEffectsFor(fn, at, list, depth + 1);
      if (!effects) return undefined;
      grew((effects.height ?? 0) + 1);
      all.push(effects);
    }
    return all.length < 2 ? all[0] : {
      reads: all.flatMap((each) => each.reads), transfers: all.flatMap((each) => each.transfers),
      sources: [...new Set(all.flatMap((each) => each.sources))], unresolved: all.flatMap((each) => each.unresolved),
    };
  };
  /** The functions of the project a value is: also beside one the caller gives, which is followed there (`render ?? showName`). */
  const functionsOf = (owner: FnNode, value: Ast.Node, at: number): readonly FnNode[] | undefined => {
    const found = functionsCalled(mod, value);
    if (found.unknown || found.untyped || !found.params.every((param) => same(param.fn, owner) && !param.path.length && takesOwn(owner, param.index, at))) return undefined;
    return found.fns.map((fn) => implementationOf(mod, fn) ?? fn);
  };
  return {
    isItem,
    kind: mod.kind,
    uses: (name) => usesOf(mod, name),
    keyParameter: (owner, key) => unwrittenParameter(mod, owner, key),
    keyList: (owner, list) => unwrittenParameter(mod, owner, list, true),
    looseAt: (call, use) => {
      const index = call.arguments.indexOf(use as Ast.Expression);
      if (index < 0) return undefined;
      const { TypeFlags } = mod.host.backend.sync;
      const loose = (node: Ast.Node) => {
        const type = mod.checker.getContextualType(node as Ast.Expression);
        return type && type.flags & (TypeFlags.Any | TypeFlags.Unknown) ? mod.checker.typeToString(type) : undefined;
      };
      // (`refetch(target)`, `errorsOf(target)`: the generated module's entries that take any value read no field of it.)
      const entry = generatedEntry(mod, call);
      if (entry === REFETCH || entry === ERRORS_OF || entry === IS_STALE || entry === IS_REFRESHING) return 'quiet';
      const callee = shortText(mod, call.expression);
      const found = functionsCalled(mod, call.expression);
      // (A function of the app with a body, `readRow(value: { row: unknown })`, is looked into: see `plainCallee`.)
      if (found.fns.length && found.fns.every((each) => !!each.body)) return undefined;
      const declared = found.fns.length === 1 ? found.fns[0]!.parameters[index] : undefined;
      const literal = skipOuter(mod, use);
      if (literal.kind === mod.kind.ObjectLiteralExpression) {
        // The property that holds the item (`{ row: xs[0] }`), by its type.
        for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
          const value = property.kind === mod.kind.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === mod.kind.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
          const named = value && (property as Ast.PropertyAssignment | Ast.ShorthandPropertyAssignment).name;
          const name = named?.kind === mod.kind.Identifier ? (named as Ast.Identifier).text : undefined;
          if (!value || name === undefined || !isItem(value)) continue;
          // (The argument typed `unknown` gives its properties no type: the argument's is the place's.)
          const typed = loose(value) ?? loose(literal);
          if (typed) return { callee, place: `"${name}" of its argument`, typed };
        }
        return undefined;
      }
      const typed = isItem(use) ? loose(use) : undefined;
      if (!typed) return undefined;
      return { callee, place: declared?.name.kind === mod.kind.Identifier ? `its parameter "${textOf(mod, declared.name)}"` : `its argument ${index + 1}`, typed };
    },
    plainCallee: (call, at) => {
      if (at < 0 || skipOuter(mod, call.expression).kind !== mod.kind.Identifier) return false;
      const found = functionsCalled(mod, call.expression);
      if (found.unknown || found.untyped || found.params.length || !found.fns.length) return false;
      return found.fns.every((each) => {
        const parameter = each.parameters[at];
        if (!parameter || parameter.dotDotDotToken) return false;
        const type = withoutNullish(mod, typeAt(mod, parameter));
        const items = mod.facts.isList(type) ? listItemTypes(mod, type) : [];
        return !type.isTypeParameter() && !items.some((item) => withoutNullish(mod, item).isTypeParameter());
      });
    },
    typedCallback: (owner, callee, at, list) => {
      const found = functionsCalled(mod, callee);
      if (found.unknown || found.fns.some((each) => !!each.body)) return false;
      const signatures = mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, callee)));
      return signatures.length > 0 && signatures.every((signature) =>
        at < signature.parameters.length && ownTypeParameterAt(mod, owner, mod.facts.parameterType(signature, at), list));
    },
    looseCallback: (callback, places) => {
      const found = functionsCalled(mod, callback);
      if (found.fns.length && found.fns.every((each) => !!each.body)) return undefined;
      const { TypeFlags } = mod.host.backend.sync;
      const callee = shortText(mod, callback);
      const signature = mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, callback)))[0];
      // (Typed any or `Function`: no parameter has a type.)
      if (!signature) return { callee, place: 'its argument 1', typed: 'any' };
      if (!mayBeProjectFunction(mod, callback)) return undefined;
      for (const at of places) {
        const type = at < signature.parameters.length ? mod.facts.parameterType(signature, at) : undefined;
        if (type && type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return { callee, place: `its argument ${at + 1}`, typed: mod.checker.typeToString(type) };
      }
      return undefined;
    },
    callbackParameter: (owner, call, at, list) => {
      const index = unwrittenParameter(mod, owner, call.expression);
      if (index === undefined) return undefined;
      // (Given the list: by the type written there, `show: (items: readonly T[]) => R`, see `callbackTypedByOwn`.)
      if (list) return owner.parameters[index]!.type && callbackTypedByOwn(mod, owner, owner.parameters[index]!.type!, at, true) ? index : undefined;
      return takesOwn(owner, index, at) ? index : undefined;
    },
    holdsNothing: (node) => {
      if (primitiveOnly(mod, node)) return true;
      const { TypeFlags } = mod.host.backend.sync;
      const primitive = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void;
      // (A generic lookup, `acc[id]` of `Record<TId, number>`: what its constraint allows.)
      const base = (type: Sync.Type) => type.flags & (TypeFlags.TypeParameter | TypeFlags.IndexedAccess) ? mod.checker.getBaseConstraintOfType(type) ?? type : type;
      return unionMembers(mod, [base(typeAt(mod, node))]).every((member) => !!(member.flags & primitive));
    },
    // (Also a key a function around this one is given, `prop(key)` returning `(x) => x[key]`: what its calls pass.)
    literalNames: (key) => computedNames(mod, key) ?? keyFromAround(mod, key, fn),
    builtin: (call) => builtinCalled(mod, call),
    isConst: (name) => isConstName(mod, name),
    builtinValue: (node, name) => {
      const symbol = node.kind === mod.kind.Identifier && (node as Ast.Identifier).text === name ? symbolAt(mod, node) : undefined;
      return !!symbol && libraryDeclarations(mod, symbol.declarations);
    },
    callee: (call, at, list) => {
      // A name that declares the function, or a `const` of it; else every function the callee can be (a method of a
      // const object, either arm of a conditional), each followed, their effects together.
      const name = skipOuter(mod, call.expression);
      const named = name.kind === mod.kind.Identifier ? declarationOf(mod, name) : undefined;
      const target = calleeFunction(mod, call);
      const direct = !!target && (same(named, target) || (named?.kind === mod.kind.VariableDeclaration && isConstName(mod, (named as Ast.VariableDeclaration).name) &&
          !!(named as Ast.VariableDeclaration).initializer && same(skipOuter(mod, (named as Ast.VariableDeclaration).initializer!), target)));
      const fns = direct ? [target!] : functionsOf(fn, call.expression, at);
      return fns?.length ? effectsIn(fns, at, list) : undefined;
    },
    runs: (callback, places) => {
      const fns = functionsOf(fn, callback, places[0]!);
      if (!fns?.length || fns.some((each) => each.parameters.some((parameter, index) => parameter.dotDotDotToken || (index > 1 && !places.includes(index))))) return undefined;
      const all = places.flatMap((at) => (fns.some((each) => !!each.parameters[at]) ? [effectsIn(fns.filter((each) => !!each.parameters[at]), at, false)] : []));
      return all.includes(undefined) ? undefined : (all as Effects[]);
    },
    looseInJsx: (place, use) => {
      const { Any } = mod.host.backend.sync.TypeFlags;
      const type = mod.checker.getContextualType((place.kind === mod.kind.JsxSpreadAttribute ? place.parent : use) as Ast.Expression);
      return !!type && (!!(type.flags & Any) || looselyTyped(mod, type));
    },
    element: (opening, name, role) => looseElement(mod, depth, opening, name, role),
    ...(loose ? { loose } : {}),
  };
}

