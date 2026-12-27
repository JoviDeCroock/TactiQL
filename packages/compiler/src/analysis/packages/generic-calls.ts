/**
 * Calls of the project's own generic functions with schema data (`pluck(todos, 'text')`): the summary of such a
 * function (see generic-effects.ts) applied to what it is called with.
 */
import type { CallLike, FnNode, Input, Target, Value } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { FILLERS, isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { type Called, type Effects, type GenericFn, type Unresolved } from '../generic-effects.ts';
import { within } from '../analyze-functions.ts';
import { holderStarts } from '../loose-flows.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { followedFunctions, functionsCalled } from '../callbacks/function-values.ts';
import { implementationOf } from '../fragment-arguments.ts';
import { listItemTypes, typeMentions, unionMembers } from './row-types.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { declarationOf, signatureOf, typeAt } from '../checker-access.ts';
import { packageCode } from '../spreads/returned-items.ts';
import { looseRelations } from './loose-uses.ts';
import { keptLoosely } from './unnamed-members.ts';
import { calleeMember, isCallLike, isFnNode, isFunctionLiteral, isWrapper, literalKey, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { memberSlotsOf } from '../callbacks/feed-callbacks.ts';
import { shortText } from '../provenance.ts';
import { boundKey, genericEffects } from './generic-summaries.ts';
import { mentionsTypeParameter } from '../resolution/loose-values.ts';
import { builtinCalled, reportUnboundKey, sink, untracedProjection } from './sinks.ts';
import { usesOf } from '../argument-sites.ts';
import { isConstName } from '../bindings/assignments.ts';
import { namesItsFunction } from './keyed-callbacks.ts';
import { lineIn, returnsOf } from '../resolution/lost-reads.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { resolve } from '../resolution/traced-values.ts';
import { keptHolderOf } from '../resolution/kept-data.ts';
import { untraceable } from '../resolution/untraced-reasons.ts';
import { selectPath } from './unnamed-fields.ts';
import { listItem } from '../spreads/handed-functions.ts';
import { structuredFlows, placedData, type Placed } from './structured-data.ts';
import { libraryKeysOf } from '../callbacks/library-keys.ts';
import { readsNone, withoutUnread } from './unread-functions.ts';

/**
 * The functions of the project a call whose callee the checker does not name may run (`flag ? pick : other`), when
 * every one has a body and takes the data at `index` at a position of its type parameters (see `genericFlow`).
 */
export function genericCallees(mod: ModuleAnalysis, call: Ast.CallExpression, index: number): FnNode[] | undefined {
  const found = functionsCalled(mod, call.expression);
  if (found.unknown || found.untyped || found.params.length || found.fns.length < 2) return undefined;
  const fns = found.fns.map((fn) => implementationOf(mod, fn) ?? fn);
  return fns.every((fn) => !!fn.body && !isExternalPath(fn.getSourceFile().fileName) && !!genericFlow(mod, fn, index)) ? fns : undefined;
}

/**
 * Where a function of the project takes data at a position of one of its own type parameters: as the value (`row: T`)
 * or as the items of a list (`items: readonly T[]`). Undefined anywhere else, where its parameter's type
 * says what it reads.
 */
export function genericFlow(mod: ModuleAnalysis, fn: FnNode, index: number, rest = false): { index: number; items: boolean } | undefined {
  // (Given to a rest parameter, `...items: T[]`, where `rest`: the list of the arguments from there on.)
  const at = rest ? fn.parameters.findIndex((parameter) => !!parameter.dotDotDotToken) : -1;
  if (at >= 0 && index >= at) {
    const list = fn.parameters[at]!;
    if (list.name.kind !== mod.kind.Identifier || !fn.typeParameters?.length) return undefined;
    const items = listItemTypes(mod, withoutNullish(mod, typeAt(mod, list)));
    const item = items.length === 1 ? withoutNullish(mod, items[0]!) : undefined;
    return item?.isTypeParameter() && fn.typeParameters.some((declared) => typeAt(mod, declared.name).id === item.id) ? { index: at, items: true } : undefined;
  }
  const parameter = fn.parameters[index];
  if (!parameter || parameter.dotDotDotToken || parameter.name.kind !== mod.kind.Identifier || !fn.typeParameters?.length) return undefined;
  const data = ownData(mod, fn, typeAt(mod, parameter));
  return data && { index, items: data.items };
}

/**
 * The type parameter of a function that a type of its declaration is, or is a list of, also beside values that hold no data
 * (`T | false`, `readonly T[] | undefined`, `(T | null)[]`, `T | { error: string }`).
 */
export function ownData(mod: ModuleAnalysis, fn: FnNode, type: Sync.Type): { items: boolean; item: Sync.Type } | undefined {
  const own = (each: Sync.Type) => each.isTypeParameter() && !!fn.typeParameters?.some((declared) => typeAt(mod, declared.name).id === each.id);
  const members = unionMembers(mod, [type]);
  const item = members.find(own);
  if (item) return { items: false, item };
  for (const list of members) {
    const items = mod.facts.isList(list) ? listItemTypes(mod, list) : [];
    const each = items.length === 1 ? unionMembers(mod, items).find(own) : undefined;
    // (`[T, number]`: which of a tuple is the data is not followed.)
    if (each && mod.facts.typeArguments(list).every((part) => unionMembers(mod, [part]).some(own))) return { items: true, item: each };
  }
  return undefined;
}

/**
 * Where a function of the project takes, at `index`, a function that returns data at a position of one of its own type
 * parameters (`make: () => T`, `() => readonly T[]`, `() => Promise<T>`), or an object with a method that does
 * (`source: { make: () => T }`): the data is what its body gets where it calls that function (`make()`, `await make()`,
 * `source.make()`), walked from there as data given at `x: T` is (see `genericEffects`).
 */
export function calledFlow(mod: ModuleAnalysis, fn: FnNode, index: number): { index: number; items: boolean; called: Called } | undefined {
  // It goes by the function's declaration alone, and every call of the function asks (each member of a tuple's or a
  // list's type is fetched to find one that makes the data), so it is asked once per function and position.
  let byIndex = mod.calledFlows.get(fn);
  if (!byIndex) mod.calledFlows.set(fn, (byIndex = new Map()));
  if (byIndex.has(index)) return byIndex.get(index) ?? undefined;
  const found = calledFlowUncached(mod, fn, index);
  byIndex.set(index, found ?? null);
  return found;
}

function calledFlowUncached(mod: ModuleAnalysis, fn: FnNode, index: number): { index: number; items: boolean; called: Called } | undefined {
  const parameter = fn.parameters[index];
  if (!fn.body || !parameter || parameter.dotDotDotToken || parameter.name.kind !== mod.kind.Identifier || !fn.typeParameters?.length ||
      isExternalPath(fn.getSourceFile().fileName)) return undefined;
  const type = withoutNullish(mod, typeAt(mod, parameter));
  // (A list's or tuple's own methods, `toReversed()`, are no functions the caller gives.)
  if (mod.facts.isList(type)) return undefined;
  const members = mod.facts.callSignaturesOf(type).length ? [undefined] : mod.checker.getPropertiesOfType(type).map((property) => property.name);
  for (const member of members) {
    for (const how of ['call', 'await'] as const) {
      const called: Called = member === undefined ? how : `${how}.${member}`;
      const returned = calledReturn(mod, parameter, called);
      // What is awaited is what the call returns: a member that is not called with no arguments is awaited by none.
      if (!returned && how === 'call') break;
      if (!returned) continue;
      const data = ownData(mod, fn, returned);
      if (data) return { index, items: data.items, called };
    }
  }
  return undefined;
}

/**
 * Where a function of the project takes, at `index`, a promise of data at a position of one of its own type parameters
 * (`x: Promise<T>`, `Promise<readonly T[]>`): the data is what its body gets where it awaits it (`await x`), walked from
 * there as data given at `x: T` is (see `calledStarts`).
 */
function awaitedFlow(mod: ModuleAnalysis, fn: FnNode, index: number): { index: number; items: boolean; called: Called } | undefined {
  const parameter = fn.parameters[index];
  if (!fn.body || !parameter || parameter.dotDotDotToken || parameter.name.kind !== mod.kind.Identifier || !fn.typeParameters?.length ||
      isExternalPath(fn.getSourceFile().fileName)) return undefined;
  const held = calledReturn(mod, parameter, 'awaited');
  const data = held && ownData(mod, fn, held);
  return data && { index, items: data.items, called: 'awaited' };
}

/**
 * The name of a type parameter of a function of the project, one whose constraint names no field, that the type `at`
 * is built of where the function takes data at `index` (by prop or member `name`) and no walk takes it there: a tuple
 * (`pair: readonly [T, number]`), a Map or Set of T, an object holding one (`{ pair: [T, number] }`). What its body
 * reads of the data there goes by T, which names nothing, so the caller cannot tell what to fetch. Undefined where a
 * walk takes the position (`row: T`, `items: readonly T[]`, `make: () => T`, `x: Promise<T>`, `byId: Record<string,
 * T>`, `{ row: T }`), which decides there, where the constraint names fields (`<T extends { text: string }>`), where the
 * function returns that type parameter (the call's result is followed where it is read), and at `T` itself. Where such a
 * function also puts what it holds somewhere else, that place (see `putAway`).
 */
export function fieldlessParameterIn(mod: ModuleAnalysis, fn: FnNode, at: Sync.Type, index: number, name: string | undefined): { name: string; put?: Unresolved | 'read' } | undefined {
  if (!fn.body || !fn.typeParameters?.length || isExternalPath(fn.getSourceFile().fileName)) return undefined;
  if (name !== undefined ? heldFlow(mod, fn, name, index) :
    genericFlow(mod, fn, index, true) || calledFlow(mod, fn, index) || awaitedFlow(mod, fn, index) || valuesFlow(mod, fn, index)) return undefined;
  const type = withoutNullish(mod, at);
  // (`T` itself, by name or below a member the walks above do not start from: an explicit type argument decides it,
  // `identity<Shelf>({ items })`. A function that hands the data back, `swap(pair)` returning `[B, A]`: what the call
  // returns is followed where it is read, see return-summaries.ts.)
  if (type.isTypeParameter() || mod.facts.callSignaturesOf(type).length) return undefined;
  const returned = mod.checker.getReturnTypeOfSignature(mod.facts.declaredSignature(fn));
  const mentions = (each: Sync.Type, parameter: number, depth: number): boolean =>
    typeMentions(mod, each, parameter, 0) ||
    // (A list or type given objects that hold it: `readonly { node: T }[]`, `Connection<{ node: T }>`.)
    (depth < 3 && each.isTypeReference() && mod.facts.typeArguments(each).some((item) => mentions(withoutNullish(mod, item), parameter, depth + 1))) || (depth < 3 && !!(each.flags & mod.host.backend.sync.TypeFlags.Object) && !each.isTypeReference() &&
      !mod.facts.callSignaturesOf(each).length &&
      mod.checker.getPropertiesOfType(each).some((property) => {
        const member = mod.facts.propertyType(each, property.name);
        return !!member && mentions(withoutNullish(mod, member), parameter, depth + 1);
      }));
  for (const declared of fn.typeParameters) {
    const parameter = typeAt(mod, declared.name);
    if (!mentions(type, parameter.id, 0)) continue;
    const base = mod.checker.getBaseConstraintOfType(parameter);
    if (base && mod.checker.getPropertiesOfType(base).length) continue;
    if (mentions(withoutNullish(mod, returned), parameter.id, 0)) {
      const put = putAway(mod, fn, parameter.id);
      if (put) return { name: declared.name.text, put };
      continue;
    }
    return { name: declared.name.text };
  }
  return undefined;
}

/**
 * The members of `input` (see `memberSlotsOf`) that a package's code it is handed whole may read below, out of sight:
 * all of them, unless every other argument of the call is a key written out (`get(row, 'text')`, `pick(row, ['text'])`)
 * and none names one of them. Undefined where nothing of it is lost: not such data, not a package's code, a hook or a
 * type guard (which read nothing of it), or keys that name no such member.
 */
export function memberHandOut(mod: ModuleAnalysis, input: Input, node: CallLike): { at: Ast.Node; members: readonly string[] } | undefined {
  const k = mod.kind;
  if (input.spread || !packageCode(mod, node)) return undefined;
  const found = memberSlotsIn(mod, input.expression, 0);
  if (!found) return undefined;
  const members = found.members;
  if (node.kind !== k.CallExpression) return found;
  const call = node as Ast.CallExpression;
  if (looseRelations(mod).handed(call) === 'quiet') return undefined;
  const keys: string[] = [];
  for (const [at, argument] of call.arguments.entries()) {
    if (at === input.index) continue;
    const value = skipOuter(mod, argument);
    const each = value.kind === k.ArrayLiteralExpression ? [...(value as Ast.ArrayLiteralExpression).elements] : [value];
    const written = each.map((element) => literalKey(mod, element));
    if (!each.length || written.some((key) => key === undefined)) return found;
    keys.push(...(written as string[]));
  }
  return keys.length && keys.every((key) => !members.includes(key.split('.')[0]!)) ? undefined : found;
}

/** `memberSlotsOf` of the expression, or of the first such data an object or a list written there holds (`{ data: [row] }`). */
function memberSlotsIn(mod: ModuleAnalysis, expression: Ast.Node, depth: number): { at: Ast.Node; members: readonly string[] } | undefined {
  const k = mod.kind;
  const plain = skipOuter(mod, expression);
  if (depth < 4 && plain.kind === k.ObjectLiteralExpression) {
    for (const property of (plain as Ast.ObjectLiteralExpression).properties) {
      const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
      const found = value && memberSlotsIn(mod, value, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  if (depth < 4 && plain.kind === k.ArrayLiteralExpression) {
    for (const element of (plain as Ast.ArrayLiteralExpression).elements) {
      const found = memberSlotsIn(mod, element, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  const members = memberSlotsOf(mod, plain);
  return members.length ? { at: plain, members } : undefined;
}

/** TACTIQL1007 at data whose members have fragments of their own, handed whole to `reader`, out of sight (see `memberHandedOut`). */
export function reportMemberHandedOut(mod: ModuleAnalysis, expression: Ast.Node, members: readonly string[], reader: string): void {
  if (mod.reportedKeys.has(keyOf(expression))) return;
  mod.reportedKeys.add(keyOf(expression));
  const text = shortText(mod, expression);
  const named = members.map((member) => `"${member}"`).join(', ');
  reportAt(mod, 'error', codes.slotNotTraceable, expression,
    `"${text}" is handed whole to ${reader}, which the compiler does not follow, and the function reads the schema data of ${named} in it ` +
      `through ${members.length > 1 ? 'fragments of their own' : 'a fragment of its own'}, so a field ${reader} reads there (a path, a key) is not fetched. ` +
      `Read the fields by member (${text}.${members[0]}...) where the compiler follows each read, hand ${reader} the member itself (${text}.${members[0]}), ` +
        'or hand it only the plain values it uses, not the data.',
    { recipe: 'read-by-member' });
}

/**
 * The first use a generic function's walk finds that may reach one of `members` of the data it is given (object fields
 * the caller cannot select into from there): a read whose first step names one or is a key the call gives; a use handed
 * to a call beside keys that name one by a path, or keys the compiler cannot read; any other use the walk leaves.
 * Undefined where every use reads other fields by names written out, which the data's type selects.
 */
function reachesMembers(mod: ModuleAnalysis, walked: Effects, members: readonly string[], call: CallLike, fn: FnNode): Ast.Node | undefined {
  const k = mod.kind;
  for (const read of walked.reads) {
    const first = read.path[0];
    // (A key the call gives, `viewOf(todo, 'text')`: the names it can be there.)
    const names = !first ? undefined : 'names' in first ? first.names : call.kind === k.CallExpression ? boundKey(mod, first, call as Ast.CallExpression, fn) : undefined;
    if (!names || names.some((name) => members.includes(name))) return read.at;
  }
  for (const each of walked.unresolved) {
    if (each.kind !== 'shape') return each.at;
    let use = each.at;
    while (use.parent && isWrapper(mod, use.parent)) use = use.parent;
    const call = use.parent;
    if (call?.kind !== k.CallExpression || !(call as Ast.CallExpression).arguments.some((argument) => same(argument, use))) return each.at;
    const keys: string[] = [];
    for (const argument of (call as Ast.CallExpression).arguments) {
      if (same(argument, use)) continue;
      const value = skipOuter(mod, argument);
      const written = (value.kind === k.ArrayLiteralExpression ? [...(value as Ast.ArrayLiteralExpression).elements] : [value]).map((element) => literalKey(mod, element));
      if (!written.length || written.some((key) => key === undefined)) return each.at;
      keys.push(...(written as string[]));
    }
    if (!keys.length || keys.some((key) => members.includes(key.split('.')[0]!))) return each.at;
  }
  return undefined;
}

/** The members of an object type that hold a whole schema object, or a list of them (`author` of `Omit<Todo, 'note'>`). */
function objectMembersOf(mod: ModuleAnalysis, type: Sync.Type): readonly string[] {
  const object = withoutNullish(mod, type);
  return mod.checker.getPropertiesOfType(object).filter((property) => {
    const member = mod.facts.propertyType(object, property.name);
    const held = member && withoutNullish(mod, member);
    return !!held && (mod.facts.isList(held) ? listItemTypes(mod, held) : [held]).some((item) => mod.facts.direct(withoutNullish(mod, item)).length > 0);
  }).map((property) => property.name);
}

/** How a message names what a call or an element runs: `pick`, `<List>`. */
function genericCalleeName(mod: ModuleAnalysis, call: CallLike): string {
  return isCallLike(mod, call) ? textOf(mod, call.expression) : `<${shortText(mod, (call as Ast.JsxOpeningLikeElement).tagName)}>`;
}

/**
 * The first place in a function's body that puts a value built of a type parameter where the call's result does not show
 * it: into another parameter (`out.push(edge.node)`, `out.last = edge.node`), into something made outside the function
 * (`seen.set(id, edge.node)`, `last = edge.node`), or into text (`JSON.stringify(connection)`).
 */
function putAway(mod: ModuleAnalysis, fn: FnNode, parameter: number): Unresolved | 'read' | undefined {
  const k = mod.kind;
  const holds = (node: Ast.Node) => typeMentions(mod, withoutNullish(mod, typeAt(mod, node)), parameter, 0) || mentionsTypeParameter(mod, typeAt(mod, node), 0);
  const into = (target: Ast.Node, at: Ast.Node): Unresolved | undefined => {
    let root = skipOuter(mod, target);
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = skipOuter(mod, (root as Ast.PropertyAccessExpression).expression);
    if (root.kind === k.ThisKeyword) return { at, why: 'it stores the data', kind: 'escape', store: 'this' };
    if (root.kind !== k.Identifier) return undefined;
    const declaration = declarationOf(mod, root);
    const index = declaration ? fn.parameters.findIndex((each) => same(each, declaration) || within(declaration, each)) : -1;
    if (index >= 0) return { at, why: 'it puts the data into a container it is given', kind: 'escape', parameter: index };
    return declaration && within(declaration, fn) ? undefined : { at, why: 'it stores the data', kind: 'escape', store: (root as Ast.Identifier).text };
  };
  let found: Unresolved | 'read' | undefined;
  const visit = (node: Ast.Node): void => {
    if (found) return;
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const member = calleeMember(mod, skipOuter(mod, call.expression));
      const args = () => call.arguments.some((argument) => holds(argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument));
      if (member?.name && FILLERS.has(member.name) && args()) found = into(member.receiver, call);
      else if (member?.name === 'stringify' && builtinCalled(mod, call)?.name === 'JSON.stringify' && args()) {
        found = 'read';
      }
    } else if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken && holds((node as Ast.BinaryExpression).right)) {
      found = into((node as Ast.BinaryExpression).left, node);
    }
    if (!found) node.forEachChild(visit);
  };
  fn.body!.forEachChild(visit);
  return found;
}

/**
 * Where a component of the project takes, as its prop `name`, data at a position of one of its own type parameters
 * (`{ item: T }`, `{ items: readonly T[] }`), or a function as member `name` of its parameter `index` (`show({ row:
 * todo })` of `({ row }: { row: T })`): what its body reads of that member, walked as data given at `x: T` is.
 */
export function heldFlow(mod: ModuleAnalysis, fn: FnNode, name: string, index = 0): { index: number; items: boolean; called: Called } | undefined {
  const props = fn.parameters[index];
  if (!fn.body || !props || props.dotDotDotToken || !fn.typeParameters?.length || isExternalPath(fn.getSourceFile().fileName)) return undefined;
  const called: Called = `held.${name}`;
  const held = calledReturn(mod, props, called);
  const data = held && ownData(mod, fn, held);
  return data && { index, items: data.items, called };
}

/**
 * Where a function of the project takes, at `index`, a record of data at a position of one of its own type parameters
 * (`byId: Record<string, T>`): the data is each value it reads (`byId[id]`, `Object.values(byId)`), walked from there.
 */
export function valuesFlow(mod: ModuleAnalysis, fn: FnNode, index: number): { index: number; items: boolean; called: Called } | undefined {
  const parameter = fn.parameters[index];
  if (!fn.body || !parameter || parameter.dotDotDotToken || parameter.name.kind !== mod.kind.Identifier || !fn.typeParameters?.length ||
      isExternalPath(fn.getSourceFile().fileName)) return undefined;
  const value = calledReturn(mod, parameter, 'values');
  // (`[T, number]` is no record: which of a tuple is the data is not followed.)
  const data = value && !mod.facts.isList(withoutNullish(mod, typeAt(mod, parameter))) && ownData(mod, fn, value);
  return data && !data.items ? { index, items: false, called: 'values' } : undefined;
}

/** How a function is called (see `Called`), and the member of the parameter it is, if one. */
export function calledParts(mod: ModuleAnalysis, called: Called): { how: 'call' | 'await' | 'awaited' | 'values' | 'held' | 'inside'; member: string | undefined } {
  if (called === 'awaited' || called === 'values') return { how: called, member: undefined };
  const dot = called.indexOf('.');
  return dot < 0 ? { how: called as 'call' | 'await', member: undefined } : { how: called.slice(0, dot) as 'call' | 'await' | 'held' | 'inside', member: called.slice(dot + 1) };
}

/**
 * What calling a parameter typed as a function of no parameters returns (`make: () => T`: T), or its member's (`source:
 * { make: () => T }`), awaited for `await` (of `() => Promise<T>`, T; undefined where it returns no promise). Undefined
 * for any other parameter.
 */
export function calledReturn(mod: ModuleAnalysis, parameter: Ast.ParameterDeclaration, called: Called): Sync.Type | undefined {
  const { how, member } = calledParts(mod, called);
  let type = withoutNullish(mod, typeAt(mod, parameter));
  // (A promise of the type parameter, by its type argument: the checker awaits `Promise<T>` to `Awaited<T>`, not T.)
  // (Also one of a union, `Promise<T> | false`.)
  const promised = (type: Sync.Type): Sync.Type | undefined => {
    if (type.flags & mod.host.backend.sync.TypeFlags.Union) {
      for (const member of unionMembers(mod, [type])) {
        const found = promised(member);
        if (found) return found;
      }
      return undefined;
    }
    const promise = type;
    const name = promise.getSymbol()?.name;
    if (!promise.isTypeReference() || (name !== 'Promise' && name !== 'PromiseLike')) return undefined;
    const [argument] = mod.checker.getTypeArguments(promise);
    return argument && withoutNullish(mod, argument);
  };
  if (how === 'awaited') return promised(type);
  if (how === 'held') {
    const held = member === undefined ? undefined : mod.facts.propertyType(type, member);
    return held && withoutNullish(mod, held);
  }
  if (how === 'inside') {
    const declared = (parameter.parent as FnNode).typeParameters?.find((each) => each.name.text === member);
    return declared && typeAt(mod, declared.name);
  }
  if (how === 'values') {
    const { IndexKind } = mod.host.backend.sync;
    if (mod.facts.callSignaturesOf(type).length || mod.checker.getPropertiesOfType(type).length) return undefined;
    const value = mod.checker.getIndexTypeOfType(type, IndexKind.String);
    return value && withoutNullish(mod, value);
  }
  if (member !== undefined) {
    const property = mod.checker.getPropertiesOfType(type).find((each) => each.name === member);
    if (!property) return undefined;
    type = withoutNullish(mod, mod.facts.typesOfSymbols([property])[0]!);
  }
  const signatures = mod.facts.callSignaturesOf(type);
  if (signatures.length !== 1 || signatures[0]!.parameters.length) return undefined;
  const returned = withoutNullish(mod, mod.checker.getReturnTypeOfSignature(signatures[0]!));
  if (how === 'call') return returned;
  return promised(returned);
}

/**
 * Where the walk of a function's body from what a function it is given returns starts (see `calledFlow`): each call of the
 * parameter, or of its member, with no arguments (`make()`, `source.make()`), or each await of one (`await make()`). Any
 * other use (handed on, kept, called with arguments or not awaited) lets the data go where the walk does not follow, and is
 * said; a read of another member of the object (`source.id`) is not one.
 */
export function calledStarts(mod: ModuleAnalysis, parameter: Ast.ParameterDeclaration, items: boolean, called: Called): { starts: { node: Ast.Node; role: 'item' | 'list' | 'box' }[]; unfollowed: Unresolved[] } {
  const k = mod.kind;
  const { how, member } = calledParts(mod, called);
  const starts: { node: Ast.Node; role: 'item' | 'list' | 'box' }[] = [];
  const unfollowed: Unresolved[] = [];
  const role = items ? 'list' : 'item';
  if (how === 'held') {
    // Below a member of the parameter: its reads of that member, the names a pattern binds it to, and the object holding
    // it handed on whole (see loose-flows.ts).
    const fn = parameter.parent as FnNode;
    const found = holderStarts(fn as GenericFn, fn.parameters.indexOf(parameter), [member!], role,
      { kind: mod.kind, uses: (name) => usesOf(mod, name), isConst: (name) => isConstName(mod, name) });
    starts.push(...found.starts);
    if (found.unfollowed) unfollowed.push({ at: found.unfollowed, why: 'it takes apart the object that holds the data where the compiler does not follow it', kind: 'unfollowed' });
    return { starts, unfollowed };
  }
  const outer = (node: Ast.Node): Ast.Node => {
    let at = node;
    while (at.parent && (at.parent.kind === k.ParenthesizedExpression || at.parent.kind === k.NonNullExpression)) at = at.parent;
    return at;
  };
  for (const use of usesOf(mod, parameter.name as Ast.Identifier)) {
    if (use === parameter.name) continue;
    let at = outer(use);
    if (how === 'awaited') {
      if (at.parent?.kind === k.AwaitExpression) starts.push({ node: at.parent, role });
      else unfollowed.push({ at: use, why: 'it uses the promise of the data other than by awaiting it where it reads what it holds', kind: 'shape' });
      continue;
    }
    if (how === 'values') {
      const parent = at.parent;
      // `byId[id]`, `byId.first`: one value; `Object.values(byId)`: a list of them; `for (const id in byId)`: its keys only.
      if ((parent?.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, at)) ||
          (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, at))) {
        starts.push({ node: parent, role });
      } else if (parent?.kind === k.CallExpression && (parent as Ast.CallExpression).arguments.length === 1 &&
          builtinCalled(mod, parent as Ast.CallExpression)?.name === 'Object.values' && !items) {
        starts.push({ node: parent, role: 'list' });
      } else if (!(parent?.kind === k.ForInStatement && same((parent as Ast.ForInStatement).expression, at))) {
        unfollowed.push({ at: use, why: 'it uses the record of the data other than by reading its values', kind: 'shape' });
      }
      continue;
    }
    if (member !== undefined) {
      const access = at.parent?.kind === k.PropertyAccessExpression && (at.parent as Ast.PropertyAccessExpression).expression === at
        ? at.parent as Ast.PropertyAccessExpression : undefined;
      const name = access?.name.kind === k.Identifier ? (access.name as Ast.Identifier).text : undefined;
      if (access && name !== undefined && name !== member && !(mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, access))).length)) continue;
      if (!access || name !== member) {
        unfollowed.push({ at: use, why: 'it uses the object that makes the data other than by calling its method where it reads what it returns', kind: 'shape', maker: true });
        continue;
      }
      at = outer(access);
    }
    const call = at.parent?.kind === k.CallExpression && (at.parent as Ast.CallExpression).expression === at && !(at.parent as Ast.CallExpression).arguments.length
      ? at.parent : undefined;
    let made: Ast.Node | undefined = call;
    if (made && how === 'await') {
      let awaited: Ast.Node = made;
      while (awaited.parent?.kind === k.ParenthesizedExpression) awaited = awaited.parent;
      made = awaited.parent?.kind === k.AwaitExpression ? awaited.parent : undefined;
    }
    if (made) starts.push({ node: made, role });
    else unfollowed.push({ at: use, why: 'it uses the function that makes the data other than by calling it where it reads what it returns', kind: 'shape', maker: true });
  }
  return { starts, unfollowed };
}

/**
 * A function handed to a function of the project where it takes one that makes its data (see `calledFlow`), or an object
 * written out with such a method (`{ make: () => todo }`, also a const of the module that holds one): what each return
 * of the function holds (`jsonOf(() => todo)`) is followed through the body from where it is called, as if handed itself
 * at `x: T` (see `followGeneric`): what the body reads of it is selected, and what it hands whole to code that reads
 * every field, or to a place typed to take anything, is said, at what the function returns.
 */
export function followCalledGeneric(mod: ModuleAnalysis, call: Ast.CallExpression): void {
  const k = mod.kind;
  // (Asked of the checker only where an argument may be a function or an object written out with one: a function
  // literal, an object literal, or a name declared as either in the project.)
  const written = (node: Ast.Node): boolean => {
    const value = skipOuter(mod, node);
    if (isFunctionLiteral(mod, value) || value.kind === k.ObjectLiteralExpression) return true;
    if (value.kind !== k.Identifier) return false;
    const declared = declarationOf(mod, value);
    if (declared?.kind === k.FunctionDeclaration) return true;
    const initializer = declared?.kind === k.VariableDeclaration ? (declared as Ast.VariableDeclaration).initializer : undefined;
    return !!initializer && (isFunctionLiteral(mod, skipOuter(mod, initializer)) || skipOuter(mod, initializer).kind === k.ObjectLiteralExpression);
  };
  if (!call.arguments.some(written)) return;
  // (The function the checker resolves the call to, as for what a call returns: a generic one of the project, with its code.)
  const signature = signatureOf(mod, call);
  const declaration = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
  if (!declaration || isExternalPath(declaration.path)) return;
  const resolved = declaration.resolve();
  const named = resolved && isFnNode(mod, resolved) ? implementationOf(mod, resolved) ?? resolved : undefined;
  if (!named?.body || !named.typeParameters?.length) return;
  // (A callee that does not name its function, `const run = flag ? jsonOf : keysOf`: every function it may be, each walked.)
  const callees = namesItsFunction(mod, call, named) ? [named] : followedFunctions(mod, call.expression);
  for (const fn of callees ?? []) if (fn.typeParameters?.length) followCalledInto(mod, call, fn);
}

/** `followCalledGeneric` for one function the call may run. */
function followCalledInto(mod: ModuleAnalysis, call: Ast.CallExpression, fn: FnNode): void {
  const k = mod.kind;
  const functionsOf = (node: Ast.Node): FnNode[] => {
    const value = skipOuter(mod, node);
    return isFunctionLiteral(mod, value) ? [value as FnNode] : value.kind === k.Identifier ? followedFunctions(mod, value) ?? [] : [];
  };
  const objectOf = (node: Ast.Node): Ast.ObjectLiteralExpression | undefined => {
    const value = skipOuter(mod, node);
    if (value.kind === k.ObjectLiteralExpression) return value as Ast.ObjectLiteralExpression;
    const declared = value.kind === k.Identifier ? declarationOf(mod, value) : undefined;
    const initializer = declared?.kind === k.VariableDeclaration && isConstName(mod, (declared as Ast.VariableDeclaration).name)
      ? (declared as Ast.VariableDeclaration).initializer : undefined;
    return initializer && skipOuter(mod, initializer).kind === k.ObjectLiteralExpression ? skipOuter(mod, initializer) as Ast.ObjectLiteralExpression : undefined;
  };
  const leaves = (at: Ast.Node, into: Ast.Node[]): Ast.Node[] => {
    const inner = skipOuter(mod, at);
    if (inner.kind === k.ConditionalExpression) {
      leaves((inner as Ast.ConditionalExpression).whenTrue, into);
      leaves((inner as Ast.ConditionalExpression).whenFalse, into);
    } else if (inner.kind === k.BinaryExpression && [k.QuestionQuestionToken, k.BarBarToken].includes((inner as Ast.BinaryExpression).operatorToken.kind)) {
      leaves((inner as Ast.BinaryExpression).left, into);
      leaves((inner as Ast.BinaryExpression).right, into);
    } else into.push(inner);
    return into;
  };
  for (const [index, argument] of call.arguments.entries()) {
    if (argument.kind === k.SpreadElement) break;
    const flow = calledFlow(mod, fn, index);
    if (!flow) continue;
    const { member } = calledParts(mod, flow.called);
    let fns: FnNode[] = [];
    if (member === undefined) fns = functionsOf(argument);
    else {
      for (const property of objectOf(argument)?.properties ?? []) {
        const key = property.kind === k.SpreadAssignment ? undefined : (property as Ast.PropertyAssignment).name;
        const name = key?.kind === k.Identifier || key?.kind === k.StringLiteral ? (key as Ast.Identifier).text : undefined;
        if (name !== member) continue;
        if (property.kind === k.MethodDeclaration) fns.push(property as unknown as FnNode);
        else if (property.kind === k.PropertyAssignment) fns.push(...functionsOf((property as Ast.PropertyAssignment).initializer));
        else if (property.kind === k.ShorthandPropertyAssignment) fns.push(...functionsOf(key!));
      }
    }
    for (const made of fns) {
      for (const returned of returnsOf(mod, made).flatMap((each) => leaves(each, []))) {
        // (Also data whose schema objects have fragments of their own, or a class component's props typed with some of a
        // schema type's fields: what the body hands on of it is said, see `followGeneric`.)
        if (!carriedAt(mod, returned).length && !memberSlotsOf(mod, returned).length && !untracedProjection(mod, returned)) continue;
        followGeneric(mod, { index, name: undefined, expression: returned, spread: false }, call, fn, call, flow);
      }
    }
  }
}

/**
 * Schema data handed to a function of the project at a position of its type parameters (see `genericFlow`): the fields
 * its body reads of the data, by literal keys and by the keys this call passes for its other parameters (`pluck(todos,
 * 'done')` reads done of each todo; `pluck(todos, 'text')` elsewhere, text there), selected here, also when the result
 * is never used. The body confirms each read (`checkBody`); these are merged with whatever else selects, never in place
 * of it. True when the body's every use of the data is accounted for and nothing of it leaves the function: then nothing
 * else needs to see the data here. A key this call gives that the compiler cannot tell is TACTIQL1013.
 */
export function followGeneric(mod: ModuleAnalysis, input: Input, call: CallLike, fn: FnNode, readAt: Ast.Node = call, given?: { index: number; items: boolean; called?: Called }, placed?: Placed): boolean {
  const flow: { index: number; items: boolean; called?: Called } | undefined = given ?? genericFlow(mod, fn, input.index, true) ?? awaitedFlow(mod, fn, input.index);
  if (!flow) return false;
  // Handed by a spread (`pick(...args)`): which key lands at which parameter is not followed, and that is said. (Not a
  // list spread into the rest parameter, `pluck('title', ...rows)` of `...items: T[]`: its items are the rest's.)
  const rest = fn.parameters.findIndex((parameter) => !!parameter.dotDotDotToken);
  const args = call.kind === mod.kind.CallExpression ? (call as Ast.CallExpression).arguments : [];
  const intoRest = rest >= 0 && input.index >= rest && args.every((arg, at) => arg.kind !== mod.kind.SpreadElement || at >= rest);
  if (!intoRest && args.some((arg) => arg.kind === mod.kind.SpreadElement)) {
    reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
      `"${genericCalleeName(mod, call)}" is given "${textOf(mod, input.expression)}" in a spread, and the compiler does not follow which key each of its ` +
        'parameters gets from one, so what it reads of the data is not fetched. Pass the arguments one by one.',
      { recipe: 'type-with-fields' });
    return true;
  }
  const called = flow.called;
  const walked = fn.getSourceFile().fileName === mod.file ? genericEffects(mod, fn, flow.index, flow.items, 0, called) : mod.host.genericEffectsFor(fn, flow.index, flow.items, 0, called);
  if (!walked) return false;
  const value: Value = placed ?? resolve(mod, input.expression);
  const targets = value.targets;
  const typenames = placed?.typenames ?? carriedAt(mod, input.expression);
  // Data the compiler cannot trace to a query (`this.props.todo` of a class component): what the body does with it is
  // read where the compiler cannot add it, said as the read itself is (TACTIQL1001 with the reason), where the body uses it.
  // (Also such data typed with some of a schema type's fields, `Omit<Todo, 'note'>`, see `untracedProjection`, where a use
  // may reach one of its object fields: the others the type names are selected where the data is passed.)
  if (!targets.length && (typenames.length ? (value.why || keptHolderOf(mod, input.expression)?.kind === 'class') && (walked.reads.length || walked.unresolved.length)
    : untracedProjection(mod, input.expression) && !!reachesMembers(mod, walked, objectMembersOf(mod, typeAt(mod, input.expression)), call, fn))) {
    untraceable(mod, input.expression, value.why);
    return true;
  }
  // Data whose schema objects the caller gets as fragments of its members (`todo` of `{ todo }: { todo: Pick<Todo, 'text' |
  // 'author'> }`, see `memberSlotsOf`), where the body hands it on out of sight (`get(row, 'author.name')`): what is read
  // there below a member is in no fragment, so that is said, as where the caller hands it to the package itself.
  if (!targets.length) {
    const members = memberSlotsOf(mod, input.expression);
    const first = members.length ? reachesMembers(mod, walked, members, call, fn) : undefined;
    if (first) {
      reportMemberHandedOut(mod, input.expression, members, `"${genericCalleeName(mod, call)}" ("${shortText(mod, first)}", ` +
        `${lineIn(mod, first)})`);
      return true;
    }
  }
  if (!targets.length || !typenames.length) return false;
  const { effects, said } = unfollowedByType(mod, withoutUnread(mod, walked, call, fn), input, call, fn, flow, targets, typenames, placed?.type);
  // (Written into an object at a member typed loosely, `<Table.Provider value={{ row }}>` of a `{ row: unknown }`.)
  if (walked.kept) keptLoosely(mod, input.expression, typenames, fn, flow.index, [], walked);
  const callee = genericCalleeName(mod, call);
  const paths: string[][] = [];
  // Reads whose every step is a name written in the body (`x.author`): the analysis before this one follows them.
  const named = new Set<string[]>();
  // (Per path, the names a step's key could be where the call gives it a union of several, `key: keyof Todo`.)
  const unions = new Map<string[], (readonly string[] | undefined)[]>();
  for (const read of effects.reads) {
    let each: string[][] = [[]];
    const wide: (readonly string[] | undefined)[] = [];
    for (const step of read.path) {
      const names = call.kind === mod.kind.CallExpression ? boundKey(mod, step, call as Ast.CallExpression, fn) : 'names' in step ? step.names : undefined;
      if (!names) {
        const at = skipOuter(mod, read.at);
        reportUnboundKey(mod, at.kind === mod.kind.ElementAccessExpression ? (at as Ast.ElementAccessExpression).argumentExpression : undefined, fn, callee, input.expression);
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
      const fields = types.map((type) => mod.schema.field(type, name));
      const last = at === path.length - 1;
      if (fields.some((field) => !field || field.args.length > 0) || (last && fields.some((field) => mod.schema.compositeFieldType(field!)))) {
        if (named.has(path)) {
          leave = true;
          ok = false;
          break;
        }
        // (A key the call gives as a union, of which this name is one: the key the compiler cannot tell, said with the union.)
        const union = unions.get(path)?.[at];
        if (union) {
          reportAt(mod, 'error', codes.computedKey, input.expression,
            `Cannot tell which field "${callee}" reads on "${textOf(mod, input.expression)}": the key it is given can be any of ${union.map((each) => `"${each}"`).join(', ')}, ` +
              `and "${name}" is not a field it can read by key (it holds an object or takes arguments). Pass a literal field name or a union of the scalar fields it reads.`,
            { recipe: 'type-key' });
          return true;
        }
        reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
          `"${callee}" reads "${path.slice(0, at + 1).join('.')}" by key. Pass a scalar field that takes no arguments, or read the field and the data it needs before passing it.`,
          { recipe: 'type-with-fields' });
        return true;
      }
      const composite = mod.schema.compositeFieldType(fields[0]!);
      if (!composite) break;
      types = mod.schema.possibleTypes(composite);
    }
    if (ok) selected.push(path);
  }
  // (Recorded as reads at the call: the argument is often a read of its own, `startQuery().todos(...)`, whose field is another.)
  for (const path of selected) selectPath(mod, targets, typenames, path, input.expression, callee, readAt);
  // Where the body lets the data go out of the call's sight, or reads it by a key it makes: said here, once each.
  const escapes = effects.unresolved.filter((each) => each.kind === 'escape');
  for (const escape of escapes) reportEscape(mod, escape, input, call, fn);
  const key = effects.unresolved.find((each) => each.kind === 'key');
  if (key) {
    reportAt(mod, 'error', codes.computedKey, input.expression,
      `Cannot tell which field "${callee}" reads on "${textOf(mod, input.expression)}": ${key.why} ("${shortText(mod, key.at)}", ${lineIn(mod, key.at)}). ` +
      'Read each item with the key parameter itself, or with a literal field name.',
      { recipe: 'index-with-parameter' });
  }
  // Handed whole to code that reads or lists every field (TACTIQL1351, as `JSON.stringify(todo)` is), or to a use the
  // walk cannot follow and the rest of the analysis does not see either (a function that calls this one back).
  const whole = effects.unresolved.find((each) => each.kind === 'whole');
  if (whole) {
    reportAt(mod, 'error', codes.wholeRead, input.expression,
      `"${textOf(mod, input.expression)}" is ${typenames.join(' | ')} data that "${callee}" hands whole to ${whole.reader} ("${shortText(mod, whole.at)}", ${lineIn(mod, whole.at)}), ` +
        `which ${whole.lists ? 'lists' : 'reads'} every field the object has. The query selects the fields code reads by name, and "every field" is no ` +
        `selection, so it would get only what other code happens to read. Name the fields in "${callee}", or pass it an object of the fields it needs.`,
      { recipe: whole.lists ? 'read-fields-by-name' : 'name-the-fields' });
  }
  // Handed to a place typed to take anything: TACTIQL1352, as plain code says it (see `libraryReadsAnything`).
  const loose = effects.unresolved.find((each) => each.kind === 'loose');
  if (loose) {
    reportAt(mod, 'error', codes.libraryAny, input.expression,
      `"${textOf(mod, input.expression)}" is ${typenames.join(' | ')} data that "${callee}" hands to "${loose.reader}" as ${loose.place}, typed ${loose.typed}, ` +
        'which lets it read any field, and the compiler cannot see which it reads: only the fields the code names are fetched, so a field it reads ' +
        `would be missing at run time. Hand "${callee}" the fields it needs as a plain object, or have it hand them to "${loose.reader}".`,
      { recipe: 'hand-the-fields' });
  }
  // Handed to a package's element at a prop typed any or loosely, a context's provider (`<Table.Provider value={{ row }}>`): as a call of one is.
  const outside = effects.unresolved.find((each) => each.kind === 'outside');
  if (outside) {
    reportAt(mod, 'error', codes.libraryAny, input.expression,
      `"${textOf(mod, input.expression)}" is ${typenames.join(' | ')} data that "${callee}" hands to ${outside.reader} ("${shortText(mod, outside.at)}", ${lineIn(mod, outside.at)}) at a place typed ` +
        'any or unknown, so the compiler cannot see which fields are read there: only the fields the code names are fetched, and a field read there ' +
        `would be missing at run time. Type that place with the data's type, or hand "${callee}" the fields it needs as a plain object.`,
      { recipe: 'hand-the-fields' });
  }
  // (Data in a structure is typed where the body takes it out by the type parameter alone, and nothing after this follows
  // it there: every use the walk leaves is said.)
  if (placed) return said || escapes.length || key || whole || loose || outside ? true : reportInside(mod, input, callee, constraintNames(mod, fn, flow) ? undefined
    : effects.unresolved.find((each) => each.kind === 'unfollowed' || each.kind === 'shape') ?? (leave ? { at: effects.reads[0]!.at, why: 'it reads an object of the data and hands it on', kind: 'unfollowed' } : undefined));
  // (Of an item typed by a constraint that names fields, in a function with no key parameter, every field code can read
  // without a cast is one the constraint names, which the analysis that follows the rest of the uses selects.)
  // (In a function that takes a key of the type, a use the walk does not know may read any field by that key, and the type
  // there, `T`, names none: said too.)
  const made = !!flow.called && ['call', 'await'].includes(calledParts(mod, flow.called).how);
  const shape = effects.unresolved.find((each) => each.kind === 'shape' && !each.maker);
  let unfollowed = effects.unresolved.find((each) => each.kind === 'unfollowed') ?? (namesKey(mod, fn) ? shape ?? effects.unresolved.find((each) => each.kind === 'shape') : undefined);
  const constraint = unfollowed || (made && shape) ? constraintNames(mod, fn, flow) : undefined;
  // (Nothing else sees what a function it is given returns, `make()`: the fields the constraint names are selected here, or,
  // of a list of them, the use is said.)
  if (made && constraint && !flow.items) sink(mod, input.expression, constraint, undefined);
  else if (made && constraint) unfollowed ??= shape;
  if (unfollowed && constraint && !(made && flow.items)) leave = true;
  else if (unfollowed) {
    reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
      `"${callee}" ${unfollowed.why.replace(/^it /, '')} ("${shortText(mod, unfollowed.at)}", ${lineIn(mod, unfollowed.at)}), and the compiler does not follow the data there, so what is read of ` +
        `"${textOf(mod, input.expression)}" there is not fetched. Read the fields before the call, or have one function read them.`,
      { recipe: 'type-with-fields' });
  }
  if (said || escapes.length || key || whole || loose || outside || (unfollowed && !leave)) return true;
  // (Given back, or made into something else first, `new Proxy(x, {}) as any`.)
  const back = walked.transfers[0] ?? shape?.at;
  if (back && givesBackUntyped(mod, call, fn)) {
    reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
      `"${textOf(mod, input.expression)}" is ${typenames.join(' | ')} data that "${callee}" gives back without its type ("${shortText(mod, back)}", ${lineIn(mod, back)}), ` +
        `so what is read of it there is not fetched. Have "${callee}" return the type it is given, or the fields that are read.`,
      { recipe: 'type-with-fields' });
    return true;
  }
  return !leave && !effects.unresolved.length && !effects.transfers.length;
}

/** Whether a function gives back any by its own type (`<T>(item: T) => item as any`), and the call's result is used. (One that gives back unknown is said where the result is cast.) */
function givesBackUntyped(mod: ModuleAnalysis, call: CallLike, fn: FnNode): boolean {
  if (!(mod.checker.getReturnTypeOfSignature(mod.facts.declaredSignature(fn)).flags & mod.host.backend.sync.TypeFlags.Any)) return false;
  let used: Ast.Node = call;
  while (used.parent && isWrapper(mod, used.parent)) used = used.parent;
  return used.parent?.kind !== mod.kind.ExpressionStatement && !mod.facts.carried(typeAt(mod, used)).length;
}

/** TACTIQL1007 at data in a structure that a function uses where the walk of its body does not follow it. Whether anything was said. */
function reportInside(mod: ModuleAnalysis, input: Input, callee: string, unfollowed: Unresolved | undefined): boolean {
  if (!unfollowed) return false;
  reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
    `"${callee}" takes the data out of "${textOf(mod, input.expression)}", and ${unfollowed.why} ("${shortText(mod, unfollowed.at)}", ${lineIn(mod, unfollowed.at)}), where the ` +
      'compiler does not follow the data, so what is read of it there is not fetched. Have it return the data and read the fields where the call is, or read the fields before the call.',
    { recipe: 'type-with-fields' });
  return true;
}

/**
 * Schema data handed to a function of the project that takes it inside a structure around its type parameters
 * (`extractNodes(connection)`, see structured-data.ts): what the body reads of the data in it is selected there, for each of
 * them, or said. The fields of the structure itself are the parameter's type's to select. True where the data is followed so
 * (whether or not something was said), so that its type, which names nothing of it, is no reason to refuse the call.
 */
export function followStructured(mod: ModuleAnalysis, input: Input, call: CallLike, fn: FnNode): boolean {
  let followed = false;
  for (const flow of structuredFlows(mod, fn, input.index)) {
    const placed = placedData(mod, fn, input.index, input.expression, calledParts(mod, flow.called).member);
    if (!placed?.targets.length) continue;
    followGeneric(mod, input, call, fn, call, flow, placed);
    followed = true;
  }
  return followed;
}

/**
 * The uses a walk of a generic function leaves to the rest of the analysis (`Unresolved` of kind `shape`), which sees
 * there only the declared type, `T`: what a place typed by a type parameter reads cannot be selected from its type, so
 * each is decided here by where the data came from, the caller's. Handed to code out of sight (a package's function,
 * a function declared without a body): one that only keeps or compares it says nothing (`useState`, a type guard);
 * one that names keys of its type parameter in the same call (`get(x, 'author.name')`, `pick(x, ['text'])`) selects
 * them on the caller's data as `libraryKeys` does for the data itself (only in this module, whose nodes it reports at);
 * any other may read any field, TACTIQL1352. Any other use stays with the rest of the analysis, which follows it
 * where the data goes on (a function of the language, what the function returns, a callback's result). The effects
 * without the uses decided here, and whether anything was said.
 */
function unfollowedByType(mod: ModuleAnalysis, effects: Effects, input: Input, call: CallLike, fn: FnNode, flow: { index: number; items: boolean; called?: Called },
  targets: readonly Target[], typenames: readonly string[], placed?: Sync.Type): { effects: Effects; said: boolean } {
  const k = mod.kind;
  const shapes = effects.unresolved.filter((each) => each.kind === 'shape');
  if (!shapes.length) return { effects, said: false };
  const callee = genericCalleeName(mod, call);
  const data = textOf(mod, input.expression);
  const decided = new Set<Unresolved>();
  let said = false;
  const handed = looseRelations(mod).handed;
  for (const shape of shapes) {
    let use = shape.at;
    while (use.parent && isWrapper(mod, use.parent)) use = use.parent;
    const inner = use.parent;
    if (!inner || (inner.kind !== k.CallExpression && inner.kind !== k.NewExpression)) continue;
    const index = ((inner as Ast.CallExpression).arguments ?? []).findIndex((argument) => same(argument, use));
    if (index < 0) continue;
    // (`console.log(items)`, `String(item)`: reads no field.)
    if (builtinCalled(mod, inner as Ast.CallExpression) && handed(inner as Ast.CallExpression) === 'quiet') {
      decided.add(shape);
      continue;
    }
    // (A package's function, or one the project declares without a body, `declare function send(value: unknown): void`.)
    const name = skipOuter(mod, (inner as Ast.CallExpression).expression);
    const declared = name.kind === k.Identifier ? declarationOf(mod, name) : undefined;
    const outOfSight = packageCode(mod, inner as CallLike) || (declared?.kind === k.FunctionDeclaration && !(declared as Ast.FunctionDeclaration).body);
    if (!outOfSight) continue;
    const how = handed(inner as Ast.CallExpression);
    decided.add(shape);
    if (how === 'quiet') continue;
    // The item itself, in this module: what the call names of it, on the caller's data.
    if (inner.kind === k.CallExpression && same(skipOuter(mod, use), shape.at) && use.getSourceFile().fileName === mod.file) {
      const given = placed ?? typeAt(mod, input.expression);
      const list = mod.facts.isList(withoutNullish(mod, typeAt(mod, use)));
      const type = flow.items && !list ? listItem(mod, withoutNullish(mod, given)) ?? given : given;
      const held = { index, name: undefined, expression: use, spread: false, held: { targets, type, text: shortText(mod, use) } } as Input;
      const context = { node: inner as CallLike, fn: undefined, entry: undefined };
      if (libraryKeysOf(mod, held, context)) {
        said = true;
        continue;
      }
    }
    const reader = how ?? `"${shortText(mod, (inner as Ast.CallExpression).expression)}"`;
    reportAt(mod, 'error', codes.libraryAny, input.expression,
      `"${data}" is ${typenames.join(' | ')} data that "${callee}" hands to ${reader} ("${shortText(mod, shape.at)}", ${lineIn(mod, shape.at)}), code out of ` +
        'sight that may read any field of it, and the compiler cannot see which: only the fields the code names are fetched, so a field it reads ' +
        `would be missing at run time. Hand "${callee}" the fields it needs as a plain object, or read them before the call.`,
      { recipe: 'hand-the-fields' });
    said = true;
  }
  return { effects: decided.size ? { ...effects, unresolved: effects.unresolved.filter((each) => !decided.has(each)) } : effects, said };
}

/**
 * Data a generic function of the project lets out of the call's sight (`Unresolved` of kind `escape`), as TACTIQL1007:
 * stored outside the function, said at the store when it is in this module; put into a container or handed to a
 * function the caller passes, said at the call, naming what it passes there.
 */
export function reportEscape(mod: ModuleAnalysis, escape: Unresolved, input: Input, call: CallLike, fn: FnNode): void {
  const callee = genericCalleeName(mod, call);
  const data = textOf(mod, input.expression);
  if (escape.parameter !== undefined) {
    const given = call.kind === mod.kind.CallExpression ? (call as Ast.CallExpression).arguments[escape.parameter] : undefined;
    const parameter = fn.parameters[escape.parameter];
    if (escape.handed && readsNone(mod, call, escape.parameter, given, parameter)) return;
    const passed = given ? textOf(mod, given) : parameter?.initializer ? shortText(mod, parameter.initializer) : 'nothing';
    const name = parameter ? shortText(mod, parameter.name) : `#${escape.parameter + 1}`;
    if (escape.handed) {
      reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
        `"${callee}" hands "${data}" to "${passed}", the function this call passes for "${name}", whose parameter is not typed with the ` +
        'type parameter, so the compiler does not follow the data into it and what it reads is not fetched. Type that parameter with the ' +
        'type parameter (`(item: T) => void`), or read the fields before the call.',
        { recipe: 'callback-of-type-parameter' });
      return;
    }
    reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
      `"${callee}" puts "${data}" into "${passed}", the container this call passes for "${name}", so what reads it there is not fetched. ` +
      `Return it from "${callee}" and keep it where the call's result goes, or read the fields before the call.`,
      { recipe: 'keep-in-caller' });
    return;
  }
  const store = escape.store ?? 'a value outside the function';
  const here = escape.at.getSourceFile().fileName === mod.file;
  if (store === 'this') {
    reportAt(mod, 'error', codes.slotNotTraceable, here ? escape.at : input.expression,
      `"${callee}" stores the data it is given ${here ? '' : `(${mod.host.position(escape.at)}) `}in "this", the object it is called on or the "this" a ` +
        'callback is given, so what reads it there is not fetched for the data a call passes. ' +
        `Return it from "${callee}" and keep it where the call's result goes, or read the fields before the call.`,
      { recipe: 'keep-in-caller' });
    return;
  }
  reportAt(mod, 'error', codes.slotNotTraceable, here ? escape.at : input.expression,
    `"${callee}" ${here ? 'stores the data it is given' : `stores "${data}" (${mod.host.position(escape.at)})`} in "${store}", which is declared ` +
    'outside the function, so what reads it there is not fetched for the data a call passes. ' +
    `Return it from "${callee}" and keep it where the call's result goes (a state or a const of the component), or read the fields before the call.`,
    { recipe: 'keep-in-caller' });
}

/**
 * The constraint of the type parameter the data a generic function takes is typed by, where it names fields (`T extends {
 * text: string }`), in a function that names no key of a type (`K extends keyof T`, `key: keyof T`): then every field its
 * body can read of an item without a cast is one the constraint names.
 */
function constraintNames(mod: ModuleAnalysis, fn: FnNode, flow: { index: number; called?: Called }): Sync.Type | undefined {
  const parameter = fn.parameters[flow.index];
  if (!parameter || namesKey(mod, fn)) return undefined;
  const given = flow.called ? calledReturn(mod, parameter, flow.called) : typeAt(mod, parameter);
  const item = given && ownData(mod, fn, given)?.item;
  const base = item && mod.checker.getBaseConstraintOfType(item);
  return base && mod.checker.getPropertiesOfType(base).length ? base : undefined;
}

/** Whether a function's declaration names a key of a type (`K extends keyof T`, `key: keyof T`). */
function namesKey(mod: ModuleAnalysis, fn: FnNode): boolean {
  const k = mod.kind;
  const keyed = (node: Ast.Node | undefined): boolean => {
    if (!node) return false;
    if (node.kind === k.TypeOperator && (node as Ast.TypeOperatorNode).operator === k.KeyOfKeyword) return true;
    let found = false;
    node.forEachChild((child) => {
      found ||= keyed(child);
    });
    return found;
  };
  return !!fn.typeParameters?.some((declared) => keyed(declared.constraint)) || fn.parameters.some((parameter) => keyed(parameter.type));
}

