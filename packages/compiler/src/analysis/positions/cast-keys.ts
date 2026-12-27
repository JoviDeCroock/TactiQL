/**
 * Whether the key data is read by (`account[key]`) may be a name its type does not have, because the code casts it
 * (`'imageUrl' as keyof Known`): there, or anywhere the key comes from. That is a const or a list, a member of an object,
 * what a function returns, a prop or a parameter, each also of another module. A key no cast is found for is one of the
 * names its type says.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast } from '../../checker/backend.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { ELEMENT, ELEMENT_PARAMETERS, PICKED_ELEMENT, SAME_ELEMENTS } from '../analyze-tables.ts';
import { usesOf } from '../argument-sites.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { isAssignment } from '../bindings/assignments.ts';
import { isExternalPath } from '../builtins.ts';
import { functionsCalled } from '../callbacks/function-values.ts';
import { declarationOf, typeAt } from '../checker-access.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { returnedExpressions } from '../spreads/returned-items.ts';
import { isFnNode, isFunctionLiteral, skipOuter, textOf } from '../syntax-helpers.ts';
import { forcesKey, isCast } from './handed-on.ts';
import { listedKey, listsOtherKeys } from './listed-keys.ts';

/** Where in a value the key is: the names of the members on the way, `ELEMENT` for an item of a list or any member. */
type Path = readonly string[];

/** How far a key is followed into members: a value made of itself (`node.next.next`) would go on for ever. */
const DEEPEST = 6;

/** Whether a key of the function is one the code casts, there or where it comes from. */
export function castKeys(mod: ModuleAnalysis): (key: Ast.Node) => boolean {
  return (key) => skipOuter(mod, key) !== key ? !listedKey(mod, key, (declaration) => listOf(mod, declaration)) : castAt(mod, key, [], new Set());
}

/**
 * Whether what `node` holds at `path` may be such a key. `node` is an expression, or the declaration of a name. `seen` is
 * what the question looked at so far, in every module: a cast is searched for, so nothing is looked at twice.
 */
export function castAt(mod: ModuleAnalysis, node: Ast.Node, path: Path, seen: Set<string>): boolean {
  const k = mod.kind;
  const file = node.getSourceFile().fileName;
  if (isExternalPath(file)) return false;
  if (file !== mod.file) return mod.host.castAt(node, path, seen);
  const id = `${keyOf(node)}:${path.join('.')}`;
  if (seen.has(id) || path.length > DEEPEST) return false;
  seen.add(id);
  const from = (value: Ast.Node | undefined, below: Path = path) => !!value && castAt(mod, value, below, seen);
  switch (node.kind) {
    case k.VariableDeclaration:
      return variableAt(mod, node as Ast.VariableDeclaration, path, from);
    case k.BindingElement:
      return bindingAt(mod, node as Ast.BindingElement, path, from);
    case k.Parameter:
      return parameterAt(mod, node as Ast.ParameterDeclaration, path, seen, from);
    case k.AsExpression:
    case k.TypeAssertionExpression:
      // (`Object.keys(account) as (keyof Known)[]`: what is listed is there, of an object with no other names.)
      if (isCast(mod, node) && (!path.length || (path.length === 1 && path[0] === ELEMENT))) return forcesKey(mod, node) && (!textOf(mod, skipOuter(mod, node)).startsWith('Object.keys(') || listsOtherKeys(mod, node, typeAt(mod, node)));
      return from((node as Ast.AsExpression).expression);
    case k.ParenthesizedExpression:
    case k.NonNullExpression:
    case k.SatisfiesExpression:
      return from((node as Ast.ParenthesizedExpression).expression);
    case k.Identifier:
      return from(declarationOf(mod, node));
    case k.PropertyAccessExpression: {
      const { expression, name } = node as Ast.PropertyAccessExpression;
      // (`all.key`, of `import * as all`: the name is the module's.)
      const declared = expression.kind === k.Identifier && declarationOf(mod, expression)?.kind === k.SourceFile ? declarationOf(mod, name) : undefined;
      return declared ? from(declared) : from(expression, [name.text, ...path]);
    }
    case k.ElementAccessExpression: {
      const { expression, argumentExpression } = node as Ast.ElementAccessExpression;
      return from(expression, [argumentExpression.kind === k.StringLiteral || argumentExpression.kind === k.NumericLiteral ? (argumentExpression as Ast.StringLiteral).text : ELEMENT, ...path]);
    }
    case k.ConditionalExpression:
      return from((node as Ast.ConditionalExpression).whenTrue) || from((node as Ast.ConditionalExpression).whenFalse);
    case k.BinaryExpression:
      return from((node as Ast.BinaryExpression).left) || from((node as Ast.BinaryExpression).right);
    case k.ObjectLiteralExpression:
      return objectAt(mod, node as Ast.ObjectLiteralExpression, path, from);
    case k.ArrayLiteralExpression:
      return itemsAt(mod, (node as Ast.ArrayLiteralExpression).elements, path, from);
    case k.CallExpression:
      return resultAt(mod, node as Ast.CallExpression, path, from);
  }
  return false;
}

/** Asks the same of another value, at the same path or one of its own. */
type From = (value: Ast.Node | undefined, below?: Path) => boolean;

function variableAt(mod: ModuleAnalysis, variable: Ast.VariableDeclaration, path: Path, from: From): boolean {
  const loop = variable.parent.parent;
  if (loop?.kind === mod.kind.ForOfStatement) return from((loop as Ast.ForOfStatement).expression, [ELEMENT, ...path]);
  if (from(variable.initializer)) return true;
  // What a `let` is given later.
  return variable.name.kind === mod.kind.Identifier && !(variable.parent.flags & mod.host.backend.ast.NodeFlags.Const) &&
    usesOf(mod, variable.name as Ast.Identifier).some((use) => isAssignment(mod, use.parent) && same(use.parent.left, use) && from(use.parent.right));
}

/** `by` of `({ by }) => ...`, `const { by } = props`, `const [by, setBy] = useState(...)`. */
function bindingAt(mod: ModuleAnalysis, element: Ast.BindingElement, path: Path, from: From): boolean {
  const k = mod.kind;
  if (from(element.initializer)) return true;
  const pattern = element.parent;
  const holder = pattern.parent;
  if (element.dotDotDotToken) return from(holder);
  if (pattern.kind === k.ObjectBindingPattern) return from(holder, [nameOfProperty(mod, element.propertyName ?? element.name) ?? ELEMENT, ...path]);
  const { elements } = pattern as Ast.ArrayBindingPattern;
  const index = elements.findIndex((other) => same(other, element));
  const made = holder.kind === k.VariableDeclaration ? (holder as Ast.VariableDeclaration).initializer : undefined;
  if (index === 0 && made?.kind === k.CallExpression && /(?:^|\.)useState$/.test(textOf(mod, (made as Ast.CallExpression).expression))) {
    // A state: what it starts with, and what its setter is called with.
    const setter = elements[1]?.kind === k.BindingElement ? (elements[1] as Ast.BindingElement).name : undefined;
    return from((made as Ast.CallExpression).arguments[0]) || (setter?.kind === k.Identifier && usesOf(mod, setter as Ast.Identifier).some((use) =>
      use.parent.kind === k.CallExpression && same((use.parent as Ast.CallExpression).expression, use) && from((use.parent as Ast.CallExpression).arguments[0])));
  }
  return from(holder, [String(index), ...path]);
}

/** What a parameter is given: the items of the list its function is run for, or what the callers of its function pass. */
function parameterAt(mod: ModuleAnalysis, parameter: Ast.ParameterDeclaration, path: Path, seen: Set<string>, from: From): boolean {
  const k = mod.kind;
  const fn = parameter.parent as Ast.Node;
  if (!isFnNode(mod, fn)) return false;
  if (from(parameter.initializer)) return true;
  const index = fn.parameters.findIndex((other) => same(other, parameter));
  const call = fn.parent;
  if (isFunctionLiteral(mod, fn) && call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments[0] === fn) {
    const callee = (call as Ast.CallExpression).expression;
    if (callee.kind === k.PropertyAccessExpression) {
      const { expression, name } = callee as Ast.PropertyAccessExpression;
      const items = ELEMENT_PARAMETERS[name.text];
      if (items) return items.includes(index) && from(expression, [ELEMENT, ...path]);
    }
  }
  return !parameter.dotDotDotToken && mod.host.castByCallers(fn, index, path, seen);
}

function objectAt(mod: ModuleAnalysis, object: Ast.ObjectLiteralExpression, [name, ...below]: Path, from: From): boolean {
  const k = mod.kind;
  if (name === undefined) return false;
  for (const property of object.properties.toReversed()) {
    if (property.kind === k.SpreadAssignment) {
      if (from((property as Ast.SpreadAssignment).expression, [name, ...below])) return true;
      continue;
    }
    const own = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
    if (own !== undefined && name !== ELEMENT && own !== name) continue;
    const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
      : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
    if (from(value, below)) return true;
    if (own === name) return false;
  }
  return false;
}

/** The items of a list written there, or the arguments of a call. */
function itemsAt(mod: ModuleAnalysis, items: readonly Ast.Node[], [name, ...below]: Path, from: From): boolean {
  if (name === undefined) return false;
  const spread = items.findIndex((item) => item.kind === mod.kind.SpreadElement);
  // (After a spread, an item's place is not known.)
  const at = /^\d+$/.test(name) && (spread < 0 || Number(name) < spread) ? items.slice(Number(name), Number(name) + 1) : items;
  return at.some((item) => (item.kind === mod.kind.SpreadElement ? from((item as Ast.SpreadElement).expression, [ELEMENT, ...below]) : from(item, below)));
}

function resultAt(mod: ModuleAnalysis, call: Ast.CallExpression, path: Path, from: From): boolean {
  const k = mod.kind;
  const [first, ...rest] = path;
  const callee = skipOuter(mod, call.expression);
  if (callee.kind === k.PropertyAccessExpression) {
    const { expression, name } = callee as Ast.PropertyAccessExpression;
    if (SAME_ELEMENTS.has(name.text) && first !== undefined) return from(expression, [ELEMENT, ...rest]) || (name.text === 'concat' && call.arguments.some((each) => from(each, [ELEMENT, ...rest]) || from(each, rest)));
    if (PICKED_ELEMENT.has(name.text)) return from(expression, [ELEMENT, ...path]);
    const text = textOf(mod, callee);
    if (text === 'Object.values') return first !== undefined && from(call.arguments[0], [ELEMENT, ...rest]);
    if (text === 'Object.entries') return rest[0] === '1' && from(call.arguments[0], [ELEMENT, ...rest.slice(1)]);
    if (text === 'Object.freeze') return from(call.arguments[0]);
    // `rows.map((row) => row.key)`
    const each = call.arguments[0] && skipOuter(mod, call.arguments[0]);
    if (name.text === 'map' && first !== undefined && each && isFunctionLiteral(mod, each)) return (returnedExpressions(mod, each as FnNode) ?? []).some((value) => from(value, rest));
  }
  return functionsCalled(mod, callee).fns.some((fn) => (returnedExpressions(mod, fn) ?? []).some((value) => from(value)));
}

/** What a call or an element of this module gives a parameter of the function it runs, for `Compiler.castByCallers`. */
export function castGiven(mod: ModuleAnalysis, site: Ast.CallExpression | Ast.NewExpression | Ast.JsxOpeningLikeElement, index: number, path: Path, seen: Set<string>): boolean {
  const k = mod.kind;
  const from: From = (value, below = path) => !!value && castAt(mod, value, below, seen);
  if (site.kind === k.CallExpression || site.kind === k.NewExpression) return itemsAt(mod, (site as Ast.CallExpression).arguments ?? [], [String(index), ...path], from);
  const [name, ...below] = path;
  if (index !== 0 || name === undefined) return false;
  for (const attribute of (site as Ast.JsxOpeningLikeElement).attributes.properties.toReversed()) {
    if (attribute.kind === k.JsxSpreadAttribute) {
      if (from((attribute as Ast.JsxSpreadAttribute).expression)) return true;
      continue;
    }
    const { name: given, initializer } = attribute as Ast.JsxAttribute;
    if ((given as Ast.Identifier).text !== name) continue;
    return initializer?.kind === k.JsxExpression && from((initializer as Ast.JsxExpression).expression, below);
  }
  return false;
}

/** The list a name is given the items of: `for (const key of keys)`, `keys.map((key) => ...)`. */
function listOf(mod: ModuleAnalysis, declaration: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  if (declaration.kind === k.VariableDeclaration) {
    const loop = declaration.parent.parent;
    return loop?.kind === k.ForOfStatement ? (loop as Ast.ForOfStatement).expression : undefined;
  }
  const fn = declaration.parent;
  if (declaration.kind !== k.Parameter || !isFunctionLiteral(mod, fn) || (declaration as Ast.ParameterDeclaration).type) return undefined;
  const call = fn.parent;
  if (call?.kind !== k.CallExpression || (call as Ast.CallExpression).arguments[0] !== fn) return undefined;
  let callee: Ast.Node = (call as Ast.CallExpression).expression;
  if (callee.kind !== k.PropertyAccessExpression) return undefined;
  callee = (callee as Ast.PropertyAccessExpression).expression;
  while (callee.kind === k.ParenthesizedExpression) callee = (callee as Ast.ParenthesizedExpression).expression;
  return callee;
}
