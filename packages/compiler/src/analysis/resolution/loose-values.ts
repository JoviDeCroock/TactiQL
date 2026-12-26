/**
 * Values whose type says less than the data (`unknown`, `object`, a generic): held data, boxed values, and lists the
 * code makes.
 */
import { type FnNode, type ParamPath, type Target, type Value } from '../analysis-types.ts';
import { dedupeTargets } from '../analyze-functions.ts';
import { CYCLE, EMPTY } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { ELEMENT_KEEPERS, isExternalPath } from '../builtins.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { handsData, sealedHelper } from './resolved-calls.ts';
import { mayBeProjectFunction } from '../callbacks/function-values.ts';
import { isConstName } from '../bindings/assignments.ts';
import { usesOf } from '../argument-sites.ts';
import { calleeMember, isFnNode, isFunctionLiteral, literalKey, skipOuter, textOf } from '../syntax-helpers.ts';
import { primitiveOnly, typeAt } from '../checker-access.ts';
import { libraryCopy } from '../callbacks/whole-reads.ts';
import { returnSources } from '../owners/record-slots.ts';
import { isEmptyLiteral, mergeValues, resolve, saysNothingYet, union } from './traced-values.ts';
import { madeHere } from './written-objects.ts';
import { typeHolds } from '../returns/summaries.ts';
import { compatible, returnsOf } from './lost-reads.ts';
import { isExternalCall } from '../spreads/actions.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { withWritten } from './object-members.ts';
import { shortText } from '../provenance.ts';
import { saysNothing } from '../packages/filled-containers.ts';
import { functionOf, mayBeList } from '../fragment-arguments.ts';
import { isWithin } from './kept-data.ts';
import { calleeTarget, hookName } from '../returns/settled-bindings.ts';
import { isGlobalObject } from '../spreads/held-values.ts';
import { isListValue } from './member-types.ts';

/** Methods of a Map, Set, list or iterator that give back what it holds (`Array.from` what it is given). */
const HANDS_BACK = new Set(['get', 'values', 'keys', 'entries', 'at', 'find', 'findLast', 'pop', 'shift', 'next', 'from', 'slice', 'filter', 'toReversed', 'toSorted']);

/** A call that puts `value` under `name` of a copy of `data` (see `keyedWrite`). */
export interface KeyedWrite {
  readonly data: Ast.Node;
  readonly name: string;
  readonly value: Ast.Node;
}

/**
 * Where a helper's value goes, nothing puts data in it (see `sealedHelper`): a call of its methods given no data
 * (`group.add(...todos)` is one that is), whose result goes on the same way; a member read; an item of a list or object
 * that goes on the same way; an argument of a package's function (`useTable({ columns })`) or a tag of the DOM or a
 * package; a `const` whose every use is such a place; what a function handed to a package's function returns
 * (`useMemo(() => [...], [])`), where that call's result goes on the same way; a statement of its own. Anything else
 * (a `let`, a return, a function or component of the project) may put data in it.
 */
export function quietPlace(mod: ModuleAnalysis, expression: Ast.Node, own: (node: Ast.Node) => boolean, depth: number): boolean {
  const k = mod.kind;
  if (depth > 8) return false;
  let at: Ast.Node = expression;
  let parent = at.parent;
  while (parent && (parent.kind === k.ParenthesizedExpression || parent.kind === k.NonNullExpression || parent.kind === k.AsExpression ||
    parent.kind === k.SatisfiesExpression)) {
    at = parent;
    parent = parent.parent;
  }
  if (!parent) return false;
  if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, at)) {
    const call = parent.parent;
    if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, parent)) return true;
    return !(call as Ast.CallExpression).arguments.some((argument) => handsData(mod, argument, own)) && quietPlace(mod, call, own, depth + 1);
  }
  if (parent.kind === k.ArrayLiteralExpression || parent.kind === k.SpreadElement || parent.kind === k.SpreadAssignment) return quietPlace(mod, parent, own, depth + 1);
  if ((parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, at)) || parent.kind === k.ShorthandPropertyAssignment) {
    return !!parent.parent && quietPlace(mod, parent.parent, own, depth + 1);
  }
  if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && ((parent as Ast.CallExpression).arguments ?? []).some((argument) => same(argument, at))) {
    return !mayBeProjectFunction(mod, (parent as Ast.CallExpression).expression);
  }
  if (parent.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) {
    const tag = parent.parent.parent?.parent as Ast.JsxOpeningLikeElement | undefined;
    if (!tag?.tagName) return false;
    return (tag.tagName.kind === k.Identifier && /^[a-z]/.test((tag.tagName as Ast.Identifier).text)) || !mayBeProjectFunction(mod, tag.tagName);
  }
  if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, at)) {
    const name = (parent as Ast.VariableDeclaration).name;
    if (name.kind !== k.Identifier || !isConstName(mod, name)) return false;
    return usesOf(mod, name as Ast.Identifier).every((use) => quietPlace(mod, use, own, depth + 1));
  }
  // Returned by a function handed to a package's function (`useMemo(() => [column.display(...)], [])`).
  let fn: Ast.Node | undefined = isFunctionLiteral(mod, parent) && same((parent as FnNode).body, at) ? parent : undefined;
  if (!fn && parent.kind === k.ReturnStatement) {
    fn = parent.parent;
    while (fn && !isFunctionLiteral(mod, fn) && fn.kind !== k.FunctionDeclaration && fn.kind !== k.MethodDeclaration) fn = fn.parent;
    if (fn && !isFunctionLiteral(mod, fn)) return false;
  }
  if (fn) {
    let outer = fn.parent;
    while (outer && (outer.kind === k.ParenthesizedExpression)) outer = outer.parent;
    return outer?.kind === k.CallExpression && !mayBeProjectFunction(mod, (outer as Ast.CallExpression).expression) &&
      quietPlace(mod, outer, own, depth + 1);
  }
  return parent.kind === k.ExpressionStatement;
}

/**
 * What a library call or constructor returns: only data it was given, the same
 * objects in another box (`Object.groupBy`, `new Map(entries)`, `Array.from(set)`),
 * so it reads from the selections of its receiver and arguments, for the schema types
 * the result can hold.
 */
export function libraryResult(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression, receiver: Ast.Node | undefined): Value {
  let typenames = heldTypenames(mod, typeAt(mod, call));
  // A copy the library computes of the data (`mergeRight(todo, extra)`): the data's type, beside what it holds in its
  // fields (its author).
  if (call.kind === mod.kind.CallExpression) {
    const copy = libraryCopy(mod, call as Ast.CallExpression);
    if (Array.isArray(copy)) typenames = [...new Set([...typenames, ...copy])];
  }
  const write = call.kind === mod.kind.CallExpression ? keyedWrite(mod, call as Ast.CallExpression) : undefined;
  if (write) return writtenOver(mod, write);
  if (!typenames.length) return genericResult(mod, call, receiver) ?? heldLoosely(mod, call, receiver) ?? EMPTY;
  const passed = returnSources(mod, call.arguments ?? []);
  if (typeof passed === 'string') return { targets: EMPTY.targets, why: passed };
  const given = union(mod, [receiver, ...passed]);
  // Made from a helper no code hands data to, given none itself (`column.accessor('text')`), and going only where nothing
  // puts data in it (`quietPlace`; not `const group = helper.group(); group.add(...todos)`): it holds none either.
  if (receiver && sealedHelper(mod, receiver) && !given.targets.length && !given.why && quietPlace(mod, call, (node) => sealedHelper(mod, node), 0) &&
    passed.every((node) => resolve(mod, node).sealed || !heldTypenames(mod, typeAt(mod, node)).length)) return { targets: EMPTY.targets, sealed: true };
  const targets = compatible(mod, boxedTargets(mod, given, 0), typenames);
  // Given a value that is being worked out (`m.get(key)` while `m` is filled with what it returns): that path adds nothing.
  if (!targets.length && !given.why && [receiver, ...passed].some((node) => node && resolve(mod, node) === CYCLE)) return CYCLE;
  // Given data that cannot be traced (`new Set(getRows())`): what it hands back cannot either, for the same reason.
  return targets.length ? { targets } : given.why && !given.targets.length ? { targets, why: given.why } : EMPTY;
}

/**
 * A call of a package that gives back one piece of data with another under a name written in it (ramda's `assoc('author',
 * viewer, todo)`, remeda's `set(todo, 'author', viewer)`, `addProp(todo, 'owner', viewer)`), as its types say it: the
 * result has every property of the one, and the other's type under the name. It is `{ ...todo, author: viewer }`, and
 * followed as that. Undefined for any other call, and where both are of one type, which does not say which is under the
 * name.
 */
export function keyedWrite(mod: ModuleAnalysis, call: Ast.CallExpression): KeyedWrite | undefined {
  if (call.arguments.length !== 3 || call.arguments.some((argument) => argument.kind === mod.kind.SpreadElement)) return undefined;
  const names = call.arguments.map((argument) => literalKey(mod, argument)).filter((name) => name !== undefined);
  if (names.length !== 1 || !/^[A-Za-z_$][\w$]*$/.test(names[0]!) || !isExternalCall(mod, call)) return undefined;
  const name = names[0]!;
  const [first, second] = call.arguments.filter((argument) => literalKey(mod, argument) === undefined);
  const typesOf = (node: Ast.Node) => mod.facts.direct(withoutNullish(mod, typeAt(mod, node)));
  const result = withoutNullish(mod, typeAt(mod, call));
  const { TypeFlags } = mod.host.backend.sync;
  if (!(result.flags & (TypeFlags.Object | TypeFlags.Intersection)) || mod.facts.isList(result)) return undefined;
  const under = mod.facts.propertyType(result, name);
  const written = under ? mod.facts.direct(withoutNullish(mod, under)) : [];
  if (!written.length) return undefined;
  for (const [data, value] of [[first!, second!], [second!, first!]] as const) {
    const [own, other] = [typesOf(data), typesOf(value)];
    if (!own.length || !other.length || own.some((typename) => other.includes(typename)) || !written.every((typename) => other.includes(typename))) continue;
    const kept = mod.checker.getPropertiesOfType(withoutNullish(mod, typeAt(mod, data))).every((property) =>
      property.name === name || !!mod.facts.propertySymbol(result, property.name));
    if (kept) return { data, name, value };
  }
  return undefined;
}

/** What `{ ...data, [name]: value }` is (see `keyedWrite`). */
function writtenOver(mod: ModuleAnalysis, { data, name, value }: KeyedWrite): Value {
  const spread = resolve(mod, data);
  if (!spread.targets.length) return spread;
  const members = new Map(spread.members).set(name, [value]);
  const lazy = new Map(spread.lazy);
  lazy.delete(name);
  return { ...spread, targets: withWritten(mod, spread.targets, members, lazy, spread.computed), members, lazy: lazy.size ? lazy : undefined };
}

/**
 * A method of a Map, Set, list or iterator, or `Array.from`, that gives back what it holds, typed so that the type says
 * nothing of it (`m.get(key)` of a `Map<number, object>`, `m.keys()` of a `Map<object, number>`), where the code put
 * schema data in (`m.set(1, todo)`): the data comes back, but nothing ties what is read of it to the query, so it is
 * not followed, and a read of a field of it says why (TACTIQL1001). Undefined for any other call.
 */
function heldLoosely(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression, receiver: Ast.Node | undefined): Value | undefined {
  const k = mod.kind;
  if (call.kind !== k.CallExpression) return undefined;
  const callee = skipOuter(mod, (call as Ast.CallExpression).expression);
  const method = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : undefined;
  if (!method || !HANDS_BACK.has(method)) return undefined;
  const inputs = method === 'from' ? (call as Ast.CallExpression).arguments.slice(0, 1) : receiver ? [receiver] : [];
  if (!inputs.length || !loosely(mod, withoutNullish(mod, typeAt(mod, call)), 0)) return undefined;
  const given = union(mod, inputs);
  if (!given.targets.length) return given.why ? { targets: EMPTY.targets, why: given.why } : undefined;
  const typenames = [...new Set(given.targets.map((target) => target.set.type))].join(' | ');
  const why = `"${shortText(mod, call)}" gives back the ${typenames} data put into "${shortText(mod, inputs[0]!)}" typed ` +
    `${mod.checker.typeToString(typeAt(mod, call))}, which says nothing of what is read of it (type what it holds as ${typenames})`;
  mod.looseWhys.set(why, shortText(mod, inputs[0]!));
  return { targets: EMPTY.targets, why };
}

/** A reason of `heldLoosely`'s kind, given elsewhere (a callback's parameter typed loosely), for the container `held`. */
export function looseWhy(mod: ModuleAnalysis, why: string, held: string): string {
  mod.looseWhys.set(why, held);
  return why;
}

/** Whether an error says a reason of `heldLoosely`'s kind for the container written `held`: what is put into it is said there. */
export function looselyReported(mod: ModuleAnalysis, held: string): boolean {
  const whys = [...mod.looseWhys].filter(([, container]) => container === held).map(([why]) => why);
  return whys.length > 0 && mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && whys.some((why) => diagnostic.message.includes(why)));
}

/** Whether a reason is one of `heldLoosely`'s kind. */
export function isLooseWhy(mod: ModuleAnalysis, why: string | undefined): boolean {
  return why !== undefined && mod.looseWhys.has(why);
}

/** Whether a type says nothing of what it holds: `object`, `unknown` or `any`, or a list, iterator, tuple, Map or Set of them. */
function loosely(mod: ModuleAnalysis, type: Sync.Type, depth: number): boolean {
  const { TypeFlags, ObjectFlags } = mod.host.backend.sync;
  if (depth > 3) return false;
  if (saysNothing(mod, type)) return true;
  if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => loosely(mod, member, depth));
  if (!(type.flags & TypeFlags.Object) || !((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference)) return false;
  return mod.facts.typeArguments(type).some((argument) => loosely(mod, withoutNullish(mod, argument), depth + 1));
}

/** Whether a type is or holds (in type arguments, elements, properties and index signatures, 3 levels) a function. */
export function holdsFunctions(mod: ModuleAnalysis, type: Sync.Type | undefined, depth: number): boolean {
  const { TypeFlags, ObjectFlags, SignatureKind } = mod.host.backend.sync;
  if (!type || depth > 3) return false;
  if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => holdsFunctions(mod, member, depth));
  if (!(type.flags & TypeFlags.Object)) return false;
  if (mod.checker.getSignaturesOfType(type, SignatureKind.Call).length) return true;
  if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
    return mod.facts.typeArguments(type).some((argument) => holdsFunctions(mod, argument, depth + 1));
  }
  if (mod.checker.getIndexInfosOfType(type).some((info) => holdsFunctions(mod, info.valueType, depth + 1))) return true;
  const properties = mod.checker.getPropertiesOfType(type);
  return properties.length <= 64 && mod.facts.typesOfSymbols(properties).some((property) => holdsFunctions(mod, property, depth + 1));
}

/** Whether a type is or holds (in type arguments, elements, properties and index signatures, 4 levels) an object that is not a function. */
export function holdsObjects(mod: ModuleAnalysis, type: Sync.Type, depth: number): boolean {
  const { TypeFlags, ObjectFlags, SignatureKind } = mod.host.backend.sync;
  if (depth > 4) return false;
  if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => holdsObjects(mod, member, depth));
  if (!(type.flags & TypeFlags.Object) || mod.checker.getSignaturesOfType(type, SignatureKind.Call).length) return false;
  if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
    return mod.facts.typeArguments(type).some((argument) => holdsObjects(mod, argument, depth + 1));
  }
  const indexes = mod.checker.getIndexInfosOfType(type);
  if (indexes.length) return indexes.some((info) => holdsObjects(mod, info.valueType, depth + 1));
  return mod.checker.getPropertiesOfType(type).length > 0;
}

/**
 * In a generic function (`uniq<T>(items: T[]) { return new Set(items); }`), what a
 * library call returns of a value of a type parameter is that value's data: whatever
 * the caller passes. When it is given exactly one parameter of the function (and
 * functions besides), it hands that parameter on, and each caller reads the result as
 * what it passes for it. Undefined otherwise.
 */
function genericResult(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression, receiver: Ast.Node | undefined): Value | undefined {
  const fn = functionOf(mod, call);
  if (!fn || !inGeneric(mod, call) || !mentionsTypeParameter(mod, typeAt(mod, call), 0)) return undefined;
  const computed = memoOfParameters(mod, call);
  if (computed) return computed;
  const { SignatureKind } = mod.host.backend.sync;
  const inputs = [...(receiver ? [receiver] : []), ...(call.arguments ?? [])].filter((node) => {
    const inner = skipOuter(mod, node.kind === mod.kind.SpreadElement ? (node as Ast.SpreadElement).expression : node);
    return !isFunctionLiteral(mod, inner) && !primitiveOnly(mod, inner) && !mod.checker.getSignaturesOfType(typeAt(mod, inner), SignatureKind.Call).length;
  });
  // `connection.edges.map((edge) => edge.node)`: what the callback returns of each item, not the items.
  const made = madeOfParameters(mod, call);
  if (made) return listCallback(mod, call) && made !== EMPTY ? made : undefined;
  const params: ParamPath[] = [];
  for (const input of inputs) {
    const value = resolve(mod, input.kind === mod.kind.SpreadElement ? (input as Ast.SpreadElement).expression : input);
    if (value.targets.length || value.members || value.lazy) return undefined;
    // (Of this function, or of one around it: `useMemo(() => items.filter(keep), [items, keep])`.)
    if (value.param && isWithin(mod, call, value.param.fn)) params.push(value.param);
  }
  return params.length === 1 ? { targets: EMPTY.targets, param: params[0]! } : undefined;
}

/**
 * `useMemo(() => [...items].sort((a, b) => ...), [items, by])` in a generic hook: what its function returns of the
 * hook's parameters. Each is among the dependencies (or there are none), so the value is computed again whenever the
 * caller passes other data, and never holds an earlier query's. Undefined for any other call.
 */
function memoOfParameters(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression): Value | undefined {
  const k = mod.kind;
  if (call.kind !== k.CallExpression || hookName(mod, (call as Ast.CallExpression).expression) !== 'useMemo') return undefined;
  const [compute, dependencies] = (call as Ast.CallExpression).arguments.map((argument) => skipOuter(mod, argument));
  if (!compute || !isFunctionLiteral(mod, compute) || (dependencies && dependencies.kind !== k.ArrayLiteralExpression)) return undefined;
  const keyed = (dependencies as Ast.ArrayLiteralExpression | undefined)?.elements.map((element) => resolve(mod, element).param).filter((param) => !!param);
  const value = union(mod, returnsOf(mod, compute as FnNode));
  const read = parametersRead(mod, value, 0);
  return read?.length && read.every((param) => isWithin(mod, call, param.fn) &&
    (!keyed || keyed.some((other) => same(other.fn, param.fn) && other.index === param.index && other.path.every((name, at) => param.path[at] === name)))) ? value : undefined;
}

/** `items.map(...)`, `flatMap`, `reduce` and `Array.from(items, ...)`: what the language's method gives back is what its callback returns. */
function listCallback(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression): boolean {
  const member = call.kind === mod.kind.CallExpression ? calleeMember(mod, skipOuter(mod, (call as Ast.CallExpression).expression)) : undefined;
  if (!member?.name) return false;
  if (member.name === 'from') return isGlobalObject(mod, member.receiver, 'Array');
  return ['map', 'flatMap', 'reduce', 'reduceRight'].includes(member.name) && isListValue(mod, member.receiver);
}

/**
 * What the functions written in the call return where that is a member of the caller's data (`items.map((item) => item.node)`):
 * EMPTY where one may return something else that nothing follows (`(edge) => edge.node ?? cached`). Undefined where they
 * return only what the call is given, or values with no data (`filter`, `toSorted`).
 */
function madeOfParameters(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression): Value | undefined {
  const values: Value[] = [];
  let within = false;
  for (const argument of call.arguments ?? []) {
    const inner = skipOuter(mod, argument);
    if (!isFunctionLiteral(mod, inner)) continue;
    const returns = returnsOf(mod, inner as FnNode).filter((node) => !primitiveOnly(mod, node));
    if (!returns.length) continue;
    values.push(union(mod, returns));
    within ||= (inner as FnNode).parameters.some((parameter) => parameter.name.kind === mod.kind.Identifier && !!resolve(mod, parameter.name).param?.path.length);
  }
  const read = values.map((value) => parametersRead(mod, value, 0));
  if (read.length && read.every((params) => params?.length && params.every((param) => isWithin(mod, call, param.fn) && param.path.length))) return mergeValues(mod, values);
  return within && read.length ? EMPTY : undefined;
}

/** The parameters a value is or holds (`{ sorted, first }`); undefined when it holds anything else that is followed. */
function parametersRead(mod: ModuleAnalysis, value: Value, depth: number): ParamPath[] | undefined {
  if (value === CYCLE || value.why || value.targets.length || value.lazy || value.computed?.length || value.feed || value.result || depth > 3) return undefined;
  const found = value.param ? [value.param] : [];
  for (const nodes of value.members?.values() ?? []) {
    for (const node of nodes) {
      const held = parametersRead(mod, resolve(mod, node), depth + 1);
      if (!held) return undefined;
      found.push(...held);
    }
  }
  return found;
}

/** Whether code is inside a function with type parameters (`function uniq<T>(...)`), as the syntax says: no checker request. */
export function inGeneric(mod: ModuleAnalysis, node: Ast.Node): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (isFnNode(mod, parent) && (parent as FnNode).typeParameters?.length) return true;
  }
  return false;
}

/** Whether a type is or holds a type parameter, through unions, type arguments and plain object types (4 levels). */
export function mentionsTypeParameter(mod: ModuleAnalysis, type: Sync.Type, depth: number): boolean {
  const { TypeFlags, ObjectFlags } = mod.host.backend.sync;
  if (type.flags & TypeFlags.TypeParameter) return true;
  if (depth > 4) return false;
  if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
    return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => mentionsTypeParameter(mod, member, depth + 1));
  }
  if (!(type.flags & TypeFlags.Object) || mod.facts.direct(type).length) return false;
  if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
    return mod.facts.typeArguments(type).some((argument) => mentionsTypeParameter(mod, argument, depth + 1));
  }
  if (!((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous)) return false;
  const indexes = mod.checker.getIndexInfosOfType(type);
  if (indexes.some((info) => mentionsTypeParameter(mod, info.valueType, depth + 1))) return true;
  const properties = mod.checker.getPropertiesOfType(type);
  return properties.length > 0 && properties.length <= 64 && mod.facts.typesOfSymbols(properties).some((property) => mentionsTypeParameter(mod, property, depth + 1));
}

/**
 * The selections a value reads from, with those of what it holds when it is an object
 * the code makes (`{ item: todo }`): what a library hands on of it (`Object.entries`,
 * `structuredClone`) is its contents.
 */
export function boxedTargets(mod: ModuleAnalysis, value: Value, depth: number): readonly Target[] {
  if (depth > 3 || (!value.members && !value.lazy && !value.computed)) return value.targets;
  const targets = [...value.targets];
  for (const nodes of value.members?.values() ?? []) for (const node of nodes) targets.push(...boxedTargets(mod, resolve(mod, node), depth + 1));
  for (const get of value.lazy?.values() ?? []) targets.push(...boxedTargets(mod, get(), depth + 1));
  for (const member of value.computed ?? []) targets.push(...boxedTargets(mod, member.get(), depth + 1));
  return dedupeTargets(targets);
}

/**
 * The schema types a value of a library type may hold: in its type arguments
 * (`Map<string, Todo>`), or else in its properties and index signatures
 * (`Partial<Record<K, Todo[]>>`, what `Object.groupBy` returns).
 */
export function heldTypenames(mod: ModuleAnalysis, type: Sync.Type): readonly string[] {
  return mod.facts.held.get(type.id, () => heldTypenamesUncached(mod, type));
}

/** Reuse the walk for schema names to notice a member typed unknown. */
export function holdsUnknown(mod: ModuleAnalysis, type: Sync.Type): boolean {
  heldTypenames(mod, type);
  return mod.facts.withUnknown.has(type.id);
}

function heldTypenamesUncached(mod: ModuleAnalysis, type: Sync.Type): readonly string[] {
  const part = partOfSchemaType(mod, type);
  if (part.length) return part;
  const carried = mod.facts.carried(type);
  if (carried.length && mod.facts.direct(withoutNullish(mod, type)).length) return carried;
  // Beside the schema types it names, a type may hold boxes of others (`Map<User, { todo: Todo }[]>`).
  const names = new Set<string>(carried);
  mod.facts.prefetchContainers(type, 4);
  if (collectHeld(mod, type, names, 0, new Set())) mod.facts.withUnknown.add(type.id);
  return names.size > carried.length ? [...names].sort() : carried;
}

/**
 * A library's type made of some fields of a schema type (`Omit<Issue, 'body'>`, `Pick<T, K>`, lodash's
 * `PartialObject<T>`, what `omit()` and `pick()` return): an object type whose alias is given the schema type first and
 * whose properties are all fields of it. What it holds is that data, read where it is read. Empty otherwise.
 */
export function partOfSchemaType(mod: ModuleAnalysis, type: Sync.Type): readonly string[] {
  const { TypeFlags } = mod.host.backend.sync;
  const object = withoutNullish(mod, type);
  // (A mapped type that keeps every field, `Partial<Todo>`, is the data where it is read, and a part where it is made.)
  if (!(object.flags & TypeFlags.Object) || (mod.facts.direct(object).length && !object.isMappedType())) return [];
  const source = object.getAliasTypeArguments()[0];
  const typenames = source ? mod.facts.direct(withoutNullish(mod, source)) : [];
  if (!typenames.length) return [];
  const properties = mod.checker.getPropertiesOfType(object);
  const fields = properties.filter((property) => property.name !== '__typename');
  return fields.length && fields.every((property) => typenames.every((typename) => mod.schema.field(typename, property.name))) ? typenames : [];
}

/**
 * The schema types in a type at any depth of plain objects the code makes around the
 * data, as far as 4 levels: the properties and index signatures of object types, the
 * elements of lists and tuples, and the type arguments of other generic types
 * (`Map<string, { todo: Todo }[]>`). A schema type is not looked into.
 */
function collectHeld(mod: ModuleAnalysis, type: Sync.Type, names: Set<string>, depth: number, seen: Set<number>): boolean {
  if (seen.has(type.id)) return false;
  seen.add(type.id);
  const { TypeFlags } = mod.host.backend.sync;
  for (const name of mod.facts.carried(type)) names.add(name);
  let hidden = !!(type.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive));
  if (type.flags & TypeFlags.Union) {
    for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) {
      if (collectHeld(mod, member, names, depth, seen)) hidden = true;
    }
  } else if (depth < 4 && type.flags & TypeFlags.Object && !mod.facts.direct(type).length) {
    for (const child of mod.facts.containerChildren(type)) {
      if (collectHeld(mod, child, names, depth + 1, seen)) hidden = true;
    }
  }
  return hidden;
}

/** Whether a list holds schema data that comes from nowhere the compiler can tell (`JSON.parse(text) as { item: Todo }[]`). */
function lostItems(mod: ModuleAnalysis, list: Ast.Node): boolean {
  const value = resolve(mod, list);
  return value !== CYCLE && !value.targets.length && (!!value.why || (saysNothingYet(mod, value) && !isEmptyLiteral(mod, list) && typeHolds(mod, typeAt(mod, list)) && !madeHere(mod, list, 0, true)));
}

/** Whether an expression is a list of objects the code makes (see `listOfObjects`), whose type says nothing of schema data. */
export function madeList(mod: ModuleAnalysis, node: Ast.Node): boolean {
  return mod.facts.isList(withoutNullish(mod, typeAt(mod, node))) && !!resolve(mod, node).page;
}

/**
 * A list of objects the code makes, from an array method of a list: `map` with a
 * callback returning object literals, and what keeps the elements of such a list
 * (`filter`, `slice`, `find`, ...). Undefined for anything else.
 */
export function listOfObjects(mod: ModuleAnalysis, call: Ast.CallExpression, receiver: Ast.Node): Value | undefined {
  const member = calleeMember(mod, skipOuter(mod, call.expression));
  if (!member?.name) return undefined;
  // What the callback makes of each item: an object, or for `flatMap` a list of them.
  const made = (index: number, flat: boolean): Value | undefined => {
    const callback = call.arguments[index] && skipOuter(mod, call.arguments[index]);
    if (!callback || !isFunctionLiteral(mod, callback)) return undefined;
    const returned = returnsOf(mod, callback as FnNode).flatMap((node) => {
      const inner = skipOuter(mod, node);
      return flat && inner.kind === mod.kind.ArrayLiteralExpression ? (inner as Ast.ArrayLiteralExpression).elements : [node];
    });
    const value = union(mod, returned);
    // (Items spread beside the objects that cannot be traced, `[{ item: todo }, ...lost]`: neither can the list.)
    const lost = returned.find((node) => node.kind === mod.kind.SpreadElement && lostItems(mod, (node as Ast.SpreadElement).expression));
    if (lost) return { targets: EMPTY.targets, why: value.why ?? `"${textOf(mod, lost)}" cannot be traced` };
    return value.members || value.lazy ? { ...value, page: true } : undefined;
  };
  // `Array.from(list, (item) => ({ item }))` is `list.map(...)`.
  if (member.name === 'from' && receiver.kind === mod.kind.Identifier && (receiver as Ast.Identifier).text === 'Array' && call.arguments.length > 1) {
    const target = calleeTarget(mod, call.expression);
    const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    return !handle || isExternalPath(handle.path) ? made(1, false) : undefined;
  }
  if (!mayBeList(mod, receiver)) return undefined;
  if (member.name === 'map' || member.name === 'flatMap') return made(0, member.name === 'flatMap');
  if (!ELEMENT_KEEPERS.has(member.name)) return undefined;
  const list = resolve(mod, receiver);
  return list.page ? list : undefined;
}

