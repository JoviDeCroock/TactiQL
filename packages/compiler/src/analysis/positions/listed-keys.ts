/**
 * Keys that `Object.keys` lists and the code casts to a type's own (`Object.keys(account).map((k) => account[k as keyof
 * Known])`): which of them are fields the object read has at run time, so that the type's fields are all there is to
 * fetch.
 */
import type { Ast, Sync } from '../../checker/backend.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { usesOf } from '../argument-sites.ts';
import { isAssignment } from '../bindings/assignments.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { declarationOf, rootOf, typeAt } from '../checker-access.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { listItemTypes } from '../packages/row-types.ts';
import { isWrapper, skipOuter, textOf } from '../syntax-helpers.ts';

/** The methods of a list of keys that give back some of its own, in some order. */
const KEEPS_KEYS = new Set(['filter', 'sort', 'toSorted', 'slice', 'reverse', 'toReversed']);
/** The methods that read a list and leave it as it is. */
const READS_KEYS = new Set([...KEEPS_KEYS, 'map', 'flatMap', 'forEach', 'some', 'every', 'find', 'findIndex', 'reduce', 'includes', 'indexOf', 'join', 'length']);

/** The names a type of keys is made of (`keyof Known`, a list of them): none where it is not one of names. */
export function keyNames(mod: ModuleAnalysis, type: Sync.Type): ReadonlySet<string> {
  const { TypeFlags } = mod.host.backend.sync;
  return new Set((mod.facts.isList(type) ? listItemTypes(mod, type) : [type]).flatMap((each) => (each.flags & TypeFlags.Union ? (each as Sync.UnionOrIntersectionType).getTypes() : [each]))
    .flatMap((each) => (each.flags & TypeFlags.StringLiteral ? [(each as Sync.StringLiteralType).value] : [])));
}

/** What `Object.keys(...)` is given, where a value is that call. */
function keysOf(mod: ModuleAnalysis, value: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  const call = skipOuter(mod, value) as Ast.CallExpression;
  return call.kind === k.CallExpression && textOf(mod, call.expression) === 'Object.keys' ? call.arguments[0] : undefined;
}

/**
 * Whether a list of keys cast to a type's own (`Object.keys(LABELS) as (keyof Known)[]`) may hold one the type does not
 * have: `Object.keys` is given an object of any keys, or one whose type has a name the cast does not.
 */
export function listsOtherKeys(mod: ModuleAnalysis, list: Ast.Node, cast: Sync.Type): boolean {
  const given = keysOf(mod, list);
  if (!given) return false;
  const names = keyNames(mod, cast);
  if (!names.size) return false;
  const type = withoutNullish(mod, typeAt(mod, given));
  const own = mod.checker.getPropertiesOfType(type);
  return !own.length || mod.checker.getIndexInfosOfType(type).length > 0 || own.some(({ name }) => !names.has(name));
}

/**
 * Whether the key an object is read by is one of its own: listed by `Object.keys` of that object, there or in a const, or
 * by `for (const k in account)`; or by `Object.keys` of an object written in the code whose names the cast has.
 */
export function listedKey(mod: ModuleAnalysis, key: Ast.Node, listOf: (declaration: Ast.Node) => Ast.Node | undefined): boolean {
  const k = mod.kind;
  const name = skipOuter(mod, key);
  let read = key.parent;
  while (isWrapper(mod, read)) read = read.parent;
  if (name.kind !== k.Identifier || read.kind !== k.ElementAccessExpression) return false;
  const declaration = declarationOf(mod, name) as Ast.VariableDeclaration | Ast.ParameterDeclaration | undefined;
  if (!declaration || (declaration.kind !== k.Parameter && declaration.kind !== k.VariableDeclaration) || declaration.name.kind !== k.Identifier || assignedTo(mod, declaration.name as Ast.Identifier)) return false;
  const object = (read as Ast.ElementAccessExpression).expression;
  const loop = declaration.parent.parent;
  if (declaration.kind === k.VariableDeclaration && loop?.kind === k.ForInStatement) return sameValue(mod, (loop as Ast.ForInStatement).expression, object);
  let list = listOf(declaration);
  for (;;) {
    if (!list) return false;
    list = skipOuter(mod, list);
    const callee: Ast.Node | undefined = list.kind === k.CallExpression ? (list as Ast.CallExpression).expression : undefined;
    if (callee?.kind === k.PropertyAccessExpression && KEEPS_KEYS.has((callee as Ast.PropertyAccessExpression).name.text)) list = (callee as Ast.PropertyAccessExpression).expression;
    else if (list.kind === k.Identifier) list = constList(mod, list as Ast.Identifier);
    else break;
  }
  const given = keysOf(mod, list);
  return !!given && (sameValue(mod, given, object) || (isWritten(mod, given) && !listsOtherKeys(mod, list, typeAt(mod, key))));
}

/** What a variable that is a list is made with, where nothing changes the list afterwards. */
function constList(mod: ModuleAnalysis, name: Ast.Identifier): Ast.Node | undefined {
  const k = mod.kind;
  const declaration = declarationOf(mod, name) as Ast.VariableDeclaration | undefined;
  if (declaration?.kind !== k.VariableDeclaration || declaration.name.kind !== k.Identifier || declaration.getSourceFile().fileName !== mod.file) return undefined;
  const kept = usesOf(mod, declaration.name as Ast.Identifier).every((use) => {
    const { parent } = use;
    return parent.kind === k.PropertyAccessExpression ? READS_KEYS.has((parent as Ast.PropertyAccessExpression).name.text) : parent.kind === k.ForOfStatement && same((parent as Ast.ForOfStatement).expression, use);
  });
  return kept ? declaration.initializer : undefined;
}

/** Whether a value is an object written in the code by names, there or in a variable of the module. */
function isWritten(mod: ModuleAnalysis, value: Ast.Node): boolean {
  const k = mod.kind;
  let plain = skipOuter(mod, value);
  if (plain.kind === k.Identifier) {
    const declaration = declarationOf(mod, plain) as Ast.VariableDeclaration | undefined;
    if (declaration?.kind !== k.VariableDeclaration || declaration.type || !declaration.initializer || declaration.name.kind !== k.Identifier || assignedTo(mod, declaration.name as Ast.Identifier)) return false;
    plain = skipOuter(mod, declaration.initializer);
  }
  return plain.kind === k.ObjectLiteralExpression && (plain as Ast.ObjectLiteralExpression).properties.every((property) => property.kind !== k.SpreadAssignment);
}

/** Whether two expressions name one value: a name, or a member of one, that is not assigned to. */
function sameValue(mod: ModuleAnalysis, a: Ast.Node, b: Ast.Node): boolean {
  const k = mod.kind;
  const [left, right] = [skipOuter(mod, a), skipOuter(mod, b)];
  if (textOf(mod, left) !== textOf(mod, right)) return false;
  for (let at = left; at.kind !== k.Identifier; at = skipOuter(mod, (at as Ast.PropertyAccessExpression).expression)) if (at.kind !== k.PropertyAccessExpression) return false;
  const [one, other] = [declarationOf(mod, rootOf(mod, left)), declarationOf(mod, rootOf(mod, right))];
  if (!one || !other || keyOf(one) !== keyOf(other)) return false;
  const { name } = one as Ast.VariableDeclaration;
  return name?.kind === k.Identifier && !assignedTo(mod, name as Ast.Identifier);
}

function assignedTo(mod: ModuleAnalysis, name: Ast.Identifier): boolean {
  return name.getSourceFile().fileName === mod.file && usesOf(mod, name).some((use) => isAssignment(mod, use.parent) && same(use.parent.left, use));
}
