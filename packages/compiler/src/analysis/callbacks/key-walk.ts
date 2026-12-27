/**
 * The walk of what a call hands a package beside the data (`libraryKeys`), its other arguments and props: the strings
 * that name fields of the data at a key or name position, the lists and objects that hold them, the consts and columns
 * they are kept in, and the functions the package calls with the data.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { childColumns } from '../children-columns.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { KeyCall } from './key-call.ts';
import { pathText } from './library-routes.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { genericElement, genericMember, inList, libraryColumn, listItemTypes, memoValue, typeMentions, unionMembers } from '../packages/row-types.ts';
import { keyPosition } from '../packages/keyed-callbacks.ts';
import { withoutNullish } from './expected-types.ts';
import { isCallLike, isFunctionLiteral, literalKey, reportAt, skipOuter } from '../syntax-helpers.ts';
import { declarationOf, primitiveOnly, typeAt } from '../checker-access.ts';
import { fieldPath, handlerType, keyOrKeyList, keyRecord, plainKeyList, plainKeyType } from '../packages/key-lists.ts';
import { misspeltNear } from '../packages/unnamed-fields.ts';
import { writtenAnew } from '../resolution/object-members.ts';
import { callsRows, keysTyped, keysUntied } from './key-values.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { childProp } from '../packages/child-elements.ts';
import { carriesString } from '../packages/row-functions.ts';
import { computedNames } from '../places/passed-arguments.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { isConstName } from '../bindings/assignments.ts';
import { importedRegistry } from '../spreads/picked-values.ts';
import { followedByName } from '../spreads/handed-functions.ts';
import { shortText } from '../provenance.ts';

// A position that names a property of the data by the declaration's shape: typed as a property name
// (`string | number | symbol`, lodash's `PropertyName`, a list of them, `...props: Many<PropertyPath>[]` of `pick` on data
// that may be null), a type parameter constrained to one (`path: K` with `K extends PropertyName` of `has`), or a plain
// `string` where another overload of the same function takes a key or an iteratee of the data there (`iteratee?: string`
// of `map`). Not any string: `setItem<T>(key: string, value: T)` names no field. Handed to the call itself, or an
// element of a list handed there.
function keyPropertyName(mod: ModuleAnalysis, types: readonly Sync.Type[], depth = 0): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  if (depth > 4) return false;
  const members = unionMembers(mod, types);
  if (members.some((member) => member.flags & TypeFlags.String) && members.some((member) => member.flags & TypeFlags.Number) &&
    members.some((member) => member.flags & TypeFlags.ESSymbol)) return true;
  return members.some((member) => member.isTypeParameter() && !!member.getConstraint() && keyPropertyName(mod, [member.getConstraint()!], depth + 1));
}

/**
 * How an argument's place stands to the keys the arguments before it name, by the declared types: a step further on the
 * same path, a type parameter whose own constraint names another argument's (`Key1 extends KeysDeep<T, [Key0]>` of
 * remeda's `prop(todo, 'author', 'name')`, `K1 extends keyof T[K0]`), with that argument's index; the value under such a
 * key, not a key itself (`defaultValue: PathValue<T, A>` of `pathOr`); or neither.
 */
function keyPlace(mod: ModuleAnalysis, declared: Sync.Signature, index: number, c: KeyCall): { after: number } | 'value' | undefined {
  if (index >= declared.parameters.length) return undefined;
  // The type parameters a place takes a key by: `K`, `readonly [A, B]`, `Many<K>`.
  const keysAt = (type: Sync.Type, depth: number): number[] => {
    if (depth > 3) return [];
    if (type.isTypeParameter()) {
      const constraint = type.getConstraint();
      return constraint && (constraint.isIndexType() || keyPosition(mod, constraint, c.tied, 0)) ? [type.id] : [];
    }
    if (mod.facts.isList(type)) return listItemTypes(mod, type).flatMap((each) => keysAt(each, depth + 1));
    return unionMembers(mod, [type]).flatMap((each) => each === type ? [] : keysAt(each, depth + 1));
  };
  // (`typeMentions` asks what data a type is made of, which the key of `T[K]` is not: that too, also in `NonNullable<T[K]>`.)
  const mentions = (type: Sync.Type | undefined, parameter: number, depth: number): boolean => !!type && depth < 8 && (typeMentions(mod, type, parameter, 0) ||
    (type.isIndexType() && mentions(type.getTarget(), parameter, depth + 1)) ||
    (type.isIndexedAccessType() && [type.getIndexType(), type.getObjectType()].some((each) => mentions(each, parameter, depth + 1))) ||
    unionMembers(mod, [type]).some((each) => each !== type && mentions(each, parameter, depth + 1)) ||
    (!!(type.flags & mod.host.backend.sync.TypeFlags.Intersection) && (type as Sync.UnionOrIntersectionType).getTypes().some((each) => mentions(each, parameter, depth + 1))));
  const type = withoutNullish(mod, mod.facts.parameterType(declared, index));
  const own = keysAt(type, 0);
  const curried = c.currentCall !== c.node;
  for (let before = index - 1; before >= 0; before--) {
    if (!curried && before === c.input.index) continue;
    const keys = keysAt(mod.facts.parameterType(declared, before), 0).filter((key) => !own.includes(key));
    if (type.isTypeParameter() ? keys.some((key) => mentions(type.getConstraint(), key, 0)) : !own.length && keys.some((key) => mentions(type, key, 0))) {
      return type.isTypeParameter() && own.length ? { after: before } : 'value';
    }
  }
  return undefined;
}

/** Walks an argument handed to the call itself at its place (see `keyPlace`), after the keys the arguments before it name. */
export function keysOfArgument(mod: ModuleAnalysis, c: KeyCall, args: readonly Ast.Node[], index: number, declared: Sync.Signature): void {
  const steps: string[] = [];
  let place = keyPlace(mod, declared, index, c);
  const value = skipOuter(mod, args[index]!);
  if (place === 'value' && (literalKey(mod, value) !== undefined || primitiveOnly(mod, value))) return;
  while (place && place !== 'value') {
    const step = literalKey(mod, skipOuter(mod, args[place.after]!));
    // (A key before it known only when the program runs is said there: this one's path starts where that is not seen.)
    if (step === undefined) return;
    steps.unshift(step);
    place = keyPlace(mod, declared, place.after, c);
  }
  keysWalk(mod, c, args[index]!, [mod.facts.parameterType(declared, index)], steps.length > 0, false, steps, 0);
}

function keySiblings(mod: ModuleAnalysis, c: KeyCall, index: number): boolean {
  const callee = isCallLike(mod, c.currentCall) ? withoutNullish(mod, typeAt(mod, (c.currentCall as Ast.CallExpression).expression)) : undefined;
  return (callee ? mod.facts.callSignaturesOf(callee) : []).some((sibling) => {
    const own = new Set<number>(sibling.typeParameters ?? []);
    return own.size > 0 && index < sibling.parameters.length && keyPosition(mod, mod.facts.parameterType(sibling, index), own, 0);
  });
}

// `iteratee?: ((value: T) => number) | string` of `sumBy`: a string beside a function the data is handed to.
function keyBesideIteratee(mod: ModuleAnalysis, c: KeyCall, types: readonly Sync.Type[]): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const members = unionMembers(mod, types);
  return members.some((member) => member.flags & TypeFlags.String) && members.some((member) => mod.facts.callSignaturesOf(member).some((signature) =>
    signature.parameters.some((_, at) => [...c.tied].some((parameter) => typeMentions(mod, mod.facts.parameterType(signature, at), parameter, 0)))));
}

function keyNamePosition(mod: ModuleAnalysis, c: KeyCall, types: readonly Sync.Type[], index?: number): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  return keyPropertyName(mod, types) || keyBesideIteratee(mod, c, types) ||
    (index !== undefined && unionMembers(mod, types).some((member) => member.flags & TypeFlags.String) && keySiblings(mod, c, index));
}

// What React renders where the library also takes a function (`footer?: ReactNode | ((options: Options<TValue>) =>
// ReactNode)` of PrimeReact's DataTable): each other member of the union is one the functions return.
function keyRenderedSlot(mod: ModuleAnalysis, types: readonly Sync.Type[]): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const members = unionMembers(mod, types).filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
  const functions = members.filter((member) => mod.facts.callSignaturesOf(member).length > 0);
  if (!functions.length || functions.length === members.length || !members.some((member) => member.flags & TypeFlags.StringLike)) return false;
  const returned = new Set(functions.flatMap((member) => mod.facts.callSignaturesOf(member)
    .flatMap((signature) => unionMembers(mod, [mod.checker.getReturnTypeOfSignature(signature)]).map((each) => each.id))));
  return members.every((member) => functions.includes(member) || returned.has(member.id));
}

/**
 * A map of names to keys written beside the rows, typed by the package as strings under any name (chart.js's dataset
 * `parsing: { xAxisKey: 'text', yAxisKey: 'done' }`, `{ [key: string]: string }`): the package reads each item by its
 * values. It is a place for keys only where each value written out names a field or is near one: a record of other
 * strings (class names, labels) is not, and its values select nothing and say nothing. Where it is, each value is a key
 * there, as any other: a field path selected, a near miss TACTIQL1019, one known only when the program runs TACTIQL1013.
 */
function keyRecordValues(mod: ModuleAnalysis, c: KeyCall, initializer: Ast.Node, declaredType: readonly Sync.Type[], path: readonly string[], depth: number): boolean {
  const k = mod.kind;
  const record = skipOuter(mod, initializer);
  if (record.kind !== k.ObjectLiteralExpression || !declaredType.length || !keyRecord(mod, declaredType)) return false;
  const values = (record as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
    property.kind === k.PropertyAssignment ? [skipOuter(mod, (property as Ast.PropertyAssignment).initializer)] : []);
  const texts = values.flatMap((value) => value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral ? [(value as Ast.StringLiteral).text] : []);
  const fieldOrNear = (text: string) => c.fielded(text) ||
    !!misspeltNear(mod, c.typenames, [text.split('.')[0]!], 0, c.item);
  if (!texts.length || !texts.every(fieldOrNear)) return false;
  c.recordNamed.push(...texts.map((text) => text.split('.')[0]!));
  c.recordAt ??= record;
  c.keyPlace = true;
  for (const value of values) keysWalk(mod, c, value, [], true, false, path, depth + 1);
  return true;
}

/** Whether names make a path of fields from the data (see `fieldPath`), or from a member the code wrote into it. */
function dataPath(mod: ModuleAnalysis, c: KeyCall, parts: readonly string[]): boolean {
  if (fieldPath(mod, c.typenames, parts)) return true;
  const targets = writtenAnew(mod, c.targets, parts[0]!)?.targets ?? [];
  return targets.length > 0 && fieldPath(mod, targets.flatMap((target) => mod.schema.possibleTypes(target.set.type)), parts.slice(1));
}

/** A function written there: an arrow, a function expression, or a method of an object literal. */
function writtenFunction(mod: ModuleAnalysis, node: Ast.Node): boolean {
  return isFunctionLiteral(mod, node) || node.kind === mod.kind.MethodDeclaration;
}

export function keysWalk(mod: ModuleAnalysis, c: KeyCall, expression: Ast.Node, type: readonly Sync.Type[], keyed: boolean, mapped: boolean, path: readonly string[], depth: number): void {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  const value = skipOuter(mod, expression);
  // Deeper than the walk takes values apart (a helper's columns in a group's columns in a helper's): what its type says
  // it holds at each key position, as for any value not written out here, never nothing.
  if (depth > 8) {
    // (A function written there is followed as at any depth: what it reads walks no further.)
    if (writtenFunction(mod, value)) {
      if (!handlerType(mod, type)) c.followedFunction = true;
      keysUntied(mod, c, value as FnNode, type);
    } else keysTyped(mod, c, typeAt(mod, value), type, keyed, path, value, [], 0);
    return;
  }
  const named = !path.length && (depth === 0 ? keyNamePosition(mod, c, type, c.argumentIndex) : c.namedElements.has(keyOf(value)) && keyNamePosition(mod, c, type));
  if (same(value, skipOuter(mod, c.input.expression))) {
    // Rows inside objects the code made around them (`data={{ datasets: [{ data: todos, parsing: {...} }] }}`): the
    // maps of names to keys in the object that holds them, beside them.
    const holder = c.rowsInside?.parent;
    if (holder && !c.insideRecords && (holder.kind === k.PropertyAssignment || holder.kind === k.ShorthandPropertyAssignment) &&
      holder.parent?.kind === k.ObjectLiteralExpression) {
      c.insideRecords = true;
      for (const property of (holder.parent as Ast.ObjectLiteralExpression).properties) {
        if (property === holder || property.kind !== k.PropertyAssignment) continue;
        const initializer = (property as Ast.PropertyAssignment).initializer;
        const contextual = mod.checker.getContextualType(initializer as Ast.Expression);
        if (contextual) keyRecordValues(mod, c, initializer, [contextual], [], depth);
      }
    }
    return;
  }
  // A map of names to keys given beside the rows as a prop or an argument of its own.
  if (depth === 0 && keyRecordValues(mod, c, value, type, path, depth)) return;
  // A string or an element written there, in place or in a const, is what it shows: no key, no function it calls. (A
  // value that may hold a function is walked as any other.) But where the library also takes a function of the item
  // there, in what a call is given beside the data (match-sorter's `{ key: 'author.email' }`, typed `string |
  // ((item: T) => string)` as a label beside a function is), a string that is a path of the data is read as that path,
  // at worst fetched and not read, never dropped. (Not every string: `id: 'author'` of a column names the column.)
  if (depth > 0 && c.call && (value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral) && keyRenderedSlot(mod, type) && keyBesideIteratee(mod, c, type)) {
    const text = [...path, pathText((value as Ast.StringLiteral).text)].join('.');
    if (c.startsField(text)) c.addName(text);
    return;
  }
  // (And one known only when the program runs, where the library also takes a function of the item there: TACTIQL1013,
  // as at a name position; a union of string literals names each that is a path of the data.)
  if (depth > 0 && c.call && [k.TemplateExpression, k.Identifier, k.BinaryExpression, k.PropertyAccessExpression, k.ElementAccessExpression,
    k.CallExpression].includes(value.kind) && keyRenderedSlot(mod, type) && keyBesideIteratee(mod, c, type)) {
    const members = unionMembers(mod, [typeAt(mod, value)]);
    if (members.length && members.every((member) => member.flags & TypeFlags.StringLike)) {
      if (members.every((member) => member.isStringLiteralType())) {
        for (const member of members) if (c.startsField([...path, (member as Sync.StringLiteralType).value].join('.'))) c.addName([...path, (member as Sync.StringLiteralType).value].join('.'));
      } else c.unknown.push({ value, where: [] });
      return;
    }
  }
  if ((value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral || value.kind === k.TemplateExpression ||
    value.kind === k.JsxElement || value.kind === k.JsxSelfClosingElement || value.kind === k.JsxFragment) && keyRenderedSlot(mod, type)) return;
  if (writtenFunction(mod, value)) {
    // Handed to the call itself, it is a callback, which `callbackAt` gives what is passed beside it (followed there).
    // What it reads is how the library reads the data only where it returns a value (a label, a cell); a handler
    // (`onSubmit: (values) => void`) is given the data, which the library reads as well (see `handlerType`).
    if (!handlerType(mod, type)) c.followedFunction = true;
    if (depth > 0) keysUntied(mod, c, value as FnNode, type);
    return;
  }
  const key = keyed || type.some((each) => keyPosition(mod, each, c.tied, 0));
  if (key) c.keyPlace = true;
  // (A string beside a function of the item and an object too, match-sorter's `keys?: (string | ((item: T) => string) | { key: ... })[]`
  // where no alias names that union: a path as well.)
  const beside = !key && !named && depth > 0 && c.call && keyBesideIteratee(mod, c, type);
  if (value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral) {
    // (lodash's brackets, `list[0].text`, are the path's segments: `list.0.text`.)
    const text = pathText((value as Ast.StringLiteral).text);
    // Known to be a key, not a value that may be data (the value of lodash's `[key, value]` pair): the string itself
    // at the position, not an item of a list there. One that names no field is said where a field is near (TACTIQL1019).
    const sure = (key || named) && !inList(mod, value);
    // (Any string, from which the library computes the data's own type (`<K extends string>(key: K, values: Vars<K>)`, a
    // message's key): one that is no field, nor near one, is no key of the data.)
    if (type.length && unionMembers(mod, type).every((member) => member.isTypeParameter() && c.own.includes(member.id) && !!((member.getConstraint()?.flags ?? 0) & TypeFlags.String)) &&
      !c.startsField(text) && !misspeltNear(mod, c.typenames, text.split('.'), 0, c.item)) return;
    if (key) {
      c.addName([...path, text].join('.'));
      if (!c.writtenAt.has([...path, text].join('.'))) c.writtenAt.set([...path, text].join('.'), value);
      if (sure) c.certainKeys.add([...path, text].join('.'));
    }
    // At a name position (lodash's `map(todos, 'author.name')` resolves to `iteratee?: string`, a dotted path being no
    // `keyof T`): a field path of the data, read by name, where it starts with a field. At worst fetched and not read.
    else if ((named || beside) && c.startsField(text)) {
      c.addName(text);
      if (sure) {
        c.certainKeys.add(text);
        if (!c.writtenAt.has(text)) c.writtenAt.set(text, value);
      }
    } else if (sure && !c.unfielded.has(text)) c.unfielded.set(text, value);
    return;
  }
  if (value.kind === k.ArrayLiteralExpression && c.plainList !== undefined) {
    const name = c.plainList;
    c.plainList = undefined;
    const declared = c.listOther.find((each) => each.name === name)?.declared;
    const other: Ast.Node[] = [];
    let found = false;
    for (const each of (value as Ast.ArrayLiteralExpression).elements) {
      // (`[...more]`: what it holds is not seen here.)
      if (each.kind === k.SpreadElement) {
        c.listOther.push({ name, declared, value: each, why: 'unknown', whole: true });
        continue;
      }
      const inner = skipOuter(mod, each);
      const text = inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral ? (inner as Ast.StringLiteral).text : undefined;
      if (text !== undefined && c.fielded(text)) {
        found = true;
        const named = [...path, text].join('.');
        if (!c.names.has(named)) c.names.set(named, inner);
      } else other.push(inner);
    }
    if (found) c.plainNamed.add(name);
    for (const inner of other) {
      const literal = inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral;
      c.listOther.push({ name, declared, value: inner, why: literal ? 'no-field' : 'unknown', whole: false });
    }
    return;
  }
  if (value.kind === k.ArrayLiteralExpression) {
    const elements = (value as Ast.ArrayLiteralExpression).elements;
    const element = genericElement(mod, type);
    // A list at a name position (`pick(todo, ['done'])`, typed `Many<PropertyPath>`): its elements are names too.
    const namedList = named || (!path.length && depth === 0 && keyNamePosition(mod, c, element));
    for (const each of elements) {
      const inner = skipOuter(mod, each.kind === k.SpreadElement ? (each as Ast.SpreadElement).expression : each);
      if (namedList) c.namedElements.add(keyOf(inner));
      keysWalk(mod, c, inner, namedList && !element.length ? type : element, key, false, path, depth + 1);
    }
    // A list of strings at a key or name position may be a path (`_.get(todo, ['author', 'name'])`): that too.
    // (Not one whose every item is a field of the data and which leads nowhere as a path: `sortBy(todos, ['author', 'text'])`.)
    const texts = elements.map((each) => literalKey(mod, each));
    if ((key || namedList) && texts.length > 1 && texts.every((text) => text !== undefined) &&
      (key || c.startsField(texts.join('.'))) &&
      (!texts.every((text) => c.startsField(text)) || dataPath(mod, c, texts as string[]))) c.addName([...path, ...texts].join('.'));
    return;
  }
  if (value.kind === k.ObjectLiteralExpression) {
    keysWalkObject(mod, c, value as Ast.ObjectLiteralExpression, type, keyed, mapped, path, depth);
    return;
  }
  // Either of two values (`columns: wide ? fullColumns : compactColumns`): each walked, as when it is given alone.
  if (value.kind === k.ConditionalExpression) {
    for (const branch of [(value as Ast.ConditionalExpression).whenTrue, (value as Ast.ConditionalExpression).whenFalse]) {
      if (named) c.namedElements.add(keyOf(skipOuter(mod, branch)));
      keysWalk(mod, c, branch, type, keyed, mapped, path, depth + 1);
    }
    return;
  }
  if (value.kind === k.Identifier && keysWalkName(mod, c, value as Ast.Identifier, type, keyed, mapped, path, depth)) return;
  const memo = value.kind === k.CallExpression ? memoValue(mod, value as Ast.CallExpression) : undefined;
  if (memo) {
    keysWalk(mod, c, memo, type, keyed, mapped, path, depth + 1);
    return;
  }
  if (value.kind === k.CallExpression && libraryColumn(mod, value as Ast.CallExpression, (argument) => keysWalk(mod, c, argument, [], true, false, path, depth + 1),
    (argument, declared, ties) => {
      // The helper's own data type (`TData` of `ColumnHelper<TFeatures, TData>`), where it is the rows' type: a key of it
      // in what the argument holds (`helper.columns([{ accessorKey: 'author.name' }])`) is a key of the rows. Walked by
      // its declared type only where that names it: a definition typed without it (`{ id: string }`) names no key.
      const rows = ties.filter((tie) => mod.facts.direct(withoutNullish(mod, tie.type)).some((typename) => c.typenames.includes(typename)));
      for (const tie of rows) c.tied.add(tie.id);
      keysWalk(mod, c, argument, rows.length ? declared : [], false, false, path, depth + 1);
    })) return;
  // A string at a name position known only when the program runs (`map(todos, column)`, `column: string`): TACTIQL1013,
  // as at a key position; a union of string literals names each that is a field.
  if ((named || beside) && !key) {
    const members = unionMembers(mod, [typeAt(mod, value)]);
    if (members.some((member) => member.flags & mod.host.backend.sync.TypeFlags.StringLike)) {
      if (members.every((member) => member.isStringLiteralType())) {
        for (const member of members) {
          const text = (member as Sync.StringLiteralType).value;
          if (c.startsField(text)) c.addName(text);
        }
      } else c.unknown.push({ value, where: [] });
      return;
    }
  }
  // Any other value (a call's result, a parameter, a prop): what its type says it holds at each key position.
  keysTyped(mod, c, typeAt(mod, value), type, key, path, value, [], 0);
}

/** (An object written there, by `keysWalk`.) */
function keysWalkObject(mod: ModuleAnalysis, c: KeyCall, value: Ast.ObjectLiteralExpression, type: readonly Sync.Type[], keyed: boolean, mapped: boolean, path: readonly string[], depth: number): void {
  const k = mod.kind;
    for (const property of value.properties) {
      if (property.kind === k.SpreadAssignment) {
        keysWalk(mod, c, (property as Ast.SpreadAssignment).expression, type, keyed, mapped, path, depth + 1);
        continue;
      }
      const named = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
      // (A getter, `get accessorKey() { return 'done' as const; }`: each value it returns. A method, `cell(info) { ... }`:
      // the function itself.)
      const written = property.kind === k.PropertyAssignment ? [(property as Ast.PropertyAssignment).initializer]
        : property.kind === k.ShorthandPropertyAssignment ? [(property as Ast.ShorthandPropertyAssignment).name]
        : property.kind === k.GetAccessor ? returnsOf(mod, property as Ast.GetAccessorDeclaration)
        : property.kind === k.MethodDeclaration ? [property] : [];
      // A key only the running program knows (`{ [key]: 'done' }`): each name its type has, else any, so also one that takes a key.
      const names = named !== undefined ? [named] : computedNames(mod, ((property as Ast.PropertyAssignment).name as Ast.ComputedPropertyName).expression) ?? [];
      if (!names.length && written.some((each) => carriesString(mod, typeAt(mod, each), 0)) && (mapped || takesKeys(mod, c, type))) {
        for (const each of written) c.unknown.push({ value: mapped ? (property as Ast.PropertyAssignment).name : each, where: [] });
      }
      for (const name of names) for (const initializer of written) {
      const declaredType = mapped ? [] : genericMember(mod, type, name);
      // (Beside the rows in the object that holds them, `plot({ data: todos, parsing: {...} })`: see `recordKeys`.)
      if (value.properties.some((other) => other.kind === k.PropertyAssignment &&
        same(skipOuter(mod, (other as Ast.PropertyAssignment).initializer), skipOuter(mod, c.input.expression))) &&
        keyRecordValues(mod, c, initializer, declaredType, path, depth)) continue;
      // A key of an object whose type maps over `T` (lodash's `PartialShallow<T>`, `{ done: true }`): a field, and
      // the keys of an object written as its value are fields under it.
      if (mapped || (!declaredType.length && type.some((each) => keyPosition(mod, each, c.tied, 0)))) {
        c.addName([...path, name].join('.'));
        if (skipOuter(mod, initializer).kind === k.ObjectLiteralExpression) keysWalk(mod, c, initializer, [], false, true, [...path, name], depth + 1);
        // A function there (`filterFn: (row) => row.original.done` where the definition's type is made of mapped feature
        // types, TanStack Table 9) is called with the rows all the same: followed as any other.
        else if (writtenFunction(mod, skipOuter(mod, initializer))) keysWalk(mod, c, initializer, [], false, false, path, depth + 1);
        continue;
      }
      // (A member that is a list of them alone, `fields: string[]`, is the walk's below, see `plainList`; this one takes a
      // name, or a name or a path of them as a list, a Fuse key's `name: string | string[]`.)
      const keyMember = declaredType.length > 0 && declaredType.every((each) => plainKeyType(mod, each) || keyOrKeyList(mod, each)) &&
        !declaredType.some((each) => keyPosition(mod, each, c.tied, 0));
      if (keyMember) c.keyPlace = true;
      if (keyMember && !declaredType.every((each) => plainKeyList(mod, each))) {
        const inner = skipOuter(mod, initializer);
        const text = inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral ? (inner as Ast.StringLiteral).text : undefined;
        // A list of strings where the member takes one (papaparse's `fields: ['text']`, a Fuse key's `name: ['author',
        // 'name']`): each that names a field, and the path they make where each step is one. At worst fetched and not read.
        const texts = text === undefined && inner.kind === k.ArrayLiteralExpression && declaredType.some((each) => keyOrKeyList(mod, each))
          ? (inner as Ast.ArrayLiteralExpression).elements.map((element) => literalKey(mod, element)) : undefined;
        if (text !== undefined && c.startsField(text)) {
          c.plainNamed.add(name);
          const named = [...path, text].join('.');
          if (!c.names.has(named)) c.names.set(named, inner);
        } else if (texts?.length && texts.every((each) => each !== undefined)) {
          (inner as Ast.ArrayLiteralExpression).elements.forEach((element, index) => {
            const each = texts[index]!;
            if (!c.fielded(each)) return;
            c.plainNamed.add(name);
            const named = [...path, each].join('.');
            if (!c.names.has(named)) c.names.set(named, element);
          });
          // (A path through what the code made around the data, `['row', 'author', 'name']` of `{ row: todo }`: from
          // the data on, see `toData`.)
          const data = texts.length > 1 ? c.toData(texts.join('.')) : undefined;
          if (data !== undefined && dataPath(mod, c, data.split('.'))) {
            const named = [...path, ...texts].join('.');
            if (!c.names.has(named)) c.names.set(named, inner);
          }
        } else if (text === undefined && !writtenFunction(mod, inner)) {
          // Any other value, by the rules of a package element's props (`childColumns`): the fields a union of string
          // literals names, nothing for one that cannot carry a field name, and a string known only when the program
          // runs is `unaccounted` (said at the end).
          const prop = childProp(mod, c.call ? undefined : c.node as Ast.JsxOpeningLikeElement, '', type, new Set(), name, initializer);
          const sorted = childColumns([{ component: '', props: [prop] }], (path) => c.fielded(path));
          for (const { path: field } of sorted.keys) {
            c.plainNamed.add(name);
            const named = [...path, field].join('.');
            if (!c.names.has(named)) c.names.set(named, inner);
          }
          if (sorted.unaccounted.length || sorted.opaque.length) c.plainOther.push({ name, value: inner, types: declaredType, containers: type });
        }
      }
      if (declaredType.length && declaredType.every((each) => plainKeyList(mod, each)) && !declaredType.some((each) => keyPosition(mod, each, c.tied, 0))) {
        const outer = c.plainList;
        c.plainList = name;
        c.listOther.push({ name, declared: declaredType[0], value: initializer, why: 'unknown', whole: true });
        keysWalk(mod, c, initializer, declaredType, false, false, path, depth + 1);
        // (Seen: the list as written, here or in a const. Not: a parameter, a call's result.)
        if (c.plainList === undefined) c.listOther.splice(c.listOther.findIndex((each) => each.whole && same(each.value, initializer)), 1);
        c.plainList = outer;
        continue;
      }
      keysWalk(mod, c, initializer, declaredType, false, false, path, depth + 1);
      }
    }
}

/** Whether an object of these types has a member that takes a key of the rows (`accessorKey`), or is made of them. */
function takesKeys(mod: ModuleAnalysis, c: KeyCall, type: readonly Sync.Type[]): boolean {
  return type.some((each) => keyPosition(mod, each, c.tied, 0) || unionMembers(mod, [each]).some((member) => mod.checker.getPropertiesOfType(member).some((property) =>
    genericMember(mod, type, property.name).some((declared) => keyPosition(mod, declared, c.tied, 0) || plainKeyType(mod, declared)))));
}

/** (A name there, by `keysWalk`: whether the walk of the value ends with it.) */
function keysWalkName(mod: ModuleAnalysis, c: KeyCall, value: Ast.Identifier, type: readonly Sync.Type[], keyed: boolean, mapped: boolean, path: readonly string[], depth: number): boolean {
  const k = mod.kind;
    // A const, of this module or another (`import { columns } from './columns'`, see `importedRegistry`): its value as
    // written, where no module changes what it holds (the host's `listWriter`); else what its type says, below.
    const declaration = declarationOf(mod, value);
    const variable = declaration?.kind === k.VariableDeclaration && isConstName(mod, (declaration as Ast.VariableDeclaration).name)
      ? declaration as Ast.VariableDeclaration : undefined;
    const initializer = !variable ? undefined
      : variable.getSourceFile().fileName === mod.file ? (mod.host.listWriter(variable) ? undefined : variable.initializer)
      : importedRegistry(mod, variable);
    // A function of the project named there (`cell: renderText`, `cellRenderer: DoneCell`), declared or held in a const,
    // whose parameters reach the items through the library's types (`renderText(info: CellContext<Todo>)`), or given
    // where the library types it any. One that takes an item itself is a function handed with the data, which the
    // analysis follows (or refuses) where it is handed.
    const given = declaration?.kind === k.FunctionDeclaration ? declaration as FnNode
      : variable?.initializer && isFunctionLiteral(mod, skipOuter(mod, variable.initializer)) ? skipOuter(mod, variable.initializer) as FnNode : undefined;
    const takesItem = !!given?.body && !isExternalPath(given.getSourceFile().fileName) &&
      given.parameters.some((parameter) => mod.facts.direct(withoutNullish(mod, typeAt(mod, parameter.name))).length > 0);
    // (One that takes an item itself is followed where it is handed, `spreadsByReference`: a function beside the data. So is
    // one given at a prop or member whose every read of the data the package's type hands it, `spreadHandedByName`.)
    if ((takesItem || (depth === 0 && given?.kind === k.FunctionDeclaration && followedByName(mod, c.node, value, given))) && !handlerType(mod, type)) {
      c.followedFunction = true;
    }
    if (depth > 0 && given?.body && !takesItem && !isExternalPath(given.getSourceFile().fileName)) {
      // Of this module: followed as one written in place, and said where it is given.
      if (given.getSourceFile().fileName === mod.file) {
        keysUntied(mod, c, given, type, value);
        return true;
      }
      // Of another module: what it reads of the rows is not followed into its module (where nothing calls it with
      // them), so TACTIQL1055 at the name, when the library may call it with them.
      if (callsRows(mod, c, given, type)) {
        const once = `untied:${keyOf(c.node)}:${keyOf(value)}`;
        if (!mod.reportedKeys.has(once)) {
          mod.reportedKeys.add(once);
          const callee = shortText(mod, c.call ? (c.node as Ast.CallExpression).expression : (c.node as Ast.JsxOpeningLikeElement).tagName);
          const property = value.parent?.kind === k.PropertyAssignment || value.parent?.kind === k.ShorthandPropertyAssignment
            ? nameOfProperty(mod, (value.parent as Ast.PropertyAssignment).name) : undefined;
          const text = shortText(mod, value);
          reportAt(mod, 'error', codes.callbackUnbound, value,
            `"${text}" is a function of another module, given${property === undefined ? '' : ` as "${property}"`} to "${callee}", ` +
              `which calls it with the rows of "${c.rowsText}": what it reads of them is not followed into its ` +
              `module, so it would not be fetched. Write it in this module${property === undefined ? '' : ` (${property}: (...) => ...)`}, ` +
              'where what it reads is followed, or hand the library plain rows of the fields it needs.',
            { recipe: 'pass-function-written' });
        }
        return true;
      }
    }
    if (initializer && !c.visited.has(keyOf(initializer))) {
      c.visited.add(keyOf(initializer));
      // Another module's list: what its functions cannot have followed is said at the name that hands it, here.
      const outer = c.entered;
      if (initializer.getSourceFile().fileName !== mod.file) c.entered ??= value;
      keysWalk(mod, c, initializer, type, keyed, mapped, path, depth + 1);
      c.entered = outer;
      return true;
    }
  return false;
}

