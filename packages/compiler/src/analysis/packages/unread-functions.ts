/**
 * Functions a call hands a generic function of the project that read nothing of the data it calls them with: one written
 * there without a parameter for it (`render={() => 1}`), or none at all.
 */
import type { CallLike, FnNode } from '../analysis-types.ts';
import type { Ast } from '../../checker/backend.ts';
import { same } from '../../shared/node-keys.ts';
import { declarationOf } from '../checker-access.ts';
import type { Effects, Unresolved } from '../generic-effects.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isWrapper, skipOuter } from '../syntax-helpers.ts';

/**
 * Whether the function a call passes at `index` reads nothing it is given: none is passed (an optional callback, `empty?:
 * (items: readonly T[]) => void`), or one written there that takes no parameter (`() => 'none'`).
 */
export function readsNone(mod: ModuleAnalysis, call: CallLike, index: number, given: Ast.Node | undefined, parameter: Ast.ParameterDeclaration | undefined): boolean {
  const k = mod.kind;
  if (call.kind !== k.CallExpression || (call as Ast.CallExpression).arguments.slice(0, index + 1).some((argument) => argument.kind === k.SpreadElement)) return false;
  if (!given) return !!parameter && !parameter.initializer && !parameter.dotDotDotToken;
  return takesNone(mod, given);
}

/** Whether a value is no function, or one written there with no parameter at `index` or after it. */
function takesNone(mod: ModuleAnalysis, given: Ast.Node, index = 0): boolean {
  const k = mod.kind;
  const inner = skipOuter(mod, given);
  if (inner.kind === k.NullKeyword || (inner.kind === k.Identifier && (inner as Ast.Identifier).text === 'undefined')) return true;
  if (inner.kind !== k.ArrowFunction) return false;
  const { parameters } = inner as Ast.ArrowFunction;
  return parameters.length <= index && !parameters.some((parameter) => !!parameter.dotDotDotToken);
}

/** The effects without the calls of a function typed any that the call here passes one for which reads nothing of it (`render(item)`, of `<Rows items={todos} render={() => 1} />`). */
export function withoutUnread(mod: ModuleAnalysis, effects: Effects, call: CallLike, fn: FnNode): Effects {
  const unresolved = effects.unresolved.filter((each) => each.kind !== 'loose' || !givenNone(mod, each, call, fn));
  return unresolved.length === effects.unresolved.length ? effects : { ...effects, unresolved };
}

function givenNone(mod: ModuleAnalysis, { at }: Unresolved, call: CallLike, fn: FnNode): boolean {
  const k = mod.kind;
  let use = at;
  while (use.parent && isWrapper(mod, use.parent)) use = use.parent;
  const outer = use.parent as Ast.CallExpression | undefined;
  const index = outer?.kind === k.CallExpression ? outer.arguments.findIndex((argument) => same(argument, use)) : -1;
  // `render(item)`, or `items.map(render)`, which calls it with the item first.
  if (index >= 0 && outer!.arguments.slice(0, index).some((argument) => argument.kind === k.SpreadElement)) return false;
  const callee = index >= 0 ? outer!.expression : at.kind === k.CallExpression ? (at as Ast.CallExpression).arguments[0] : undefined;
  const place = callee && placeOf(mod, skipOuter(mod, callee), fn);
  if (!place || place.assigned) return false;
  const given = passedAt(mod, call, place);
  return given === 'none' ? !place.defaulted : !!given && takesNone(mod, given, Math.max(index, 0));
}

interface Place {
  readonly index: number;
  readonly prop: string | undefined;
  readonly defaulted: boolean;
  readonly assigned: boolean;
}

/** Which parameter of a function a name in it is, or which member of one: `render`, `props.render`. */
function placeOf(mod: ModuleAnalysis, callee: Ast.Node, fn: FnNode): Place | undefined {
  const k = mod.kind;
  const access = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression) : undefined;
  const name = access ? skipOuter(mod, access.expression) : callee;
  if (name.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, name) as Ast.ParameterDeclaration | Ast.BindingElement | undefined;
  if (!declaration || (declaration.kind !== k.Parameter && declaration.kind !== k.BindingElement)) return undefined;
  const taken = declaration.kind === k.BindingElement ? (declaration as Ast.BindingElement) : undefined;
  const parameter = taken ? taken.parent.parent : declaration;
  const index = fn.parameters.findIndex((each) => same(each, parameter));
  if (index < 0 || fn.parameters.slice(0, index + 1).some((each) => !!each.dotDotDotToken) || (taken && (access || taken.dotDotDotToken))) return undefined;
  const key = taken?.propertyName ?? taken?.name;
  if (taken && key?.kind !== k.Identifier) return undefined;
  const prop = taken ? (key as Ast.Identifier).text : access?.name.text;
  return { index, prop, defaulted: !!(taken ?? parameter as Ast.ParameterDeclaration).initializer || !!(parameter as Ast.ParameterDeclaration).initializer, assigned: changes(mod, fn, (name as Ast.Identifier).text, !!access) };
}

/** Whether a function may put another value in a name of it than the one passed: `render = render ?? shown`, `props.render = shown`, or `props` handed on (`object`). */
function changes(mod: ModuleAnalysis, fn: FnNode, name: string, object: boolean): boolean {
  const k = mod.kind;
  let found = false;
  const visit = (node: Ast.Node, written: boolean): void => {
    if (found) return;
    if (node.kind === k.Identifier && (node as Ast.Identifier).text === name) {
      const { parent } = node;
      const member = parent.kind === k.PropertyAccessExpression;
      if (member && same((parent as Ast.PropertyAccessExpression).name, node)) return;
      found = written || (object && !member);
      return;
    }
    if (node.kind === k.BinaryExpression) {
      const { left, operatorToken, right } = node as Ast.BinaryExpression;
      visit(left, written || (operatorToken.kind >= k.FirstAssignment && operatorToken.kind <= k.LastAssignment));
      return visit(right, written);
    }
    const loop = node.kind === k.ForOfStatement || node.kind === k.ForInStatement ? (node as Ast.ForOfStatement).initializer : undefined;
    node.forEachChild((child) => visit(child, written || (!!loop && same(child, loop))));
  };
  if (fn.body) visit(fn.body, false);
  return found;
}

/** What a call passes there: `none` where it says so by leaving it out, undefined where that cannot be told. */
function passedAt(mod: ModuleAnalysis, call: CallLike, { index, prop }: Place): Ast.Node | 'none' | undefined {
  const k = mod.kind;
  if (call.kind === k.CallExpression) {
    const { arguments: given } = call as Ast.CallExpression;
    if (given.slice(0, index + 1).some((argument) => argument.kind === k.SpreadElement)) return undefined;
    if (prop === undefined) return given[index] ?? 'none';
    const object = given[index] && skipOuter(mod, given[index]!);
    if (object?.kind !== k.ObjectLiteralExpression) return undefined;
    const { properties } = object as Ast.ObjectLiteralExpression;
    if (!properties.every((each) => each.kind === k.PropertyAssignment && (each as Ast.PropertyAssignment).name.kind === k.Identifier)) return undefined;
    const named = (properties as readonly Ast.Node[]).findLast((each) => ((each as Ast.PropertyAssignment).name as Ast.Identifier).text === prop);
    return named ? (named as Ast.PropertyAssignment).initializer : 'none';
  }
  if ((call.kind !== k.JsxOpeningElement && call.kind !== k.JsxSelfClosingElement) || index !== 0 || prop === undefined || prop === 'children') return undefined;
  const { properties } = (call as Ast.JsxOpeningLikeElement).attributes;
  if (properties.some((each) => each.kind === k.JsxSpreadAttribute)) return undefined;
  const attribute = properties.find((each) => ((each as Ast.JsxAttribute).name as Ast.Identifier).text === prop) as Ast.JsxAttribute | undefined;
  if (!attribute) return 'none';
  return attribute.initializer?.kind === k.JsxExpression ? (attribute.initializer as Ast.JsxExpression).expression : undefined;
}
