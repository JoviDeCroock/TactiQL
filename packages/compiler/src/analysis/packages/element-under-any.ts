/**
 * What a value typed any was before the code typed it so: `tabs.map((tab: any) => tab.props.todo)`, `const tab: any = tabs[0]`,
 * `(tabs[0] as any).props`. For the props of an element (see `element-props.ts`), whose type holds no schema data, so that
 * nothing else says what the any hides.
 */
import type { Ast, Sync } from '../../checker/backend.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { declarationOf, typeAt } from '../checker-access.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isFunctionLiteral, skipOuter } from '../syntax-helpers.ts';
import { listItemTypes } from './row-types.ts';

/** How many names, casts and items the value is followed through. */
const STEPS = 6;

/** The type of a value, or of what it was given where it is typed any, or a list of any. */
export function typeUnderAny(mod: ModuleAnalysis, node: Ast.Node, depth = 0): Sync.Type {
  const type = withoutNullish(mod, typeAt(mod, node));
  return hidden(mod, type) && depth < STEPS ? withoutNullish(mod, givenAs(mod, node, depth + 1) ?? type) : type;
}

/** Whether a type is any, or a list of it. */
function hidden(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  return !!(type.flags & TypeFlags.Any) || (mod.facts.isList(type) && listItemTypes(mod, type).some((item) => !!(item.flags & TypeFlags.Any)));
}

function givenAs(mod: ModuleAnalysis, node: Ast.Node, depth: number): Sync.Type | undefined {
  const k = mod.kind;
  if (node.kind === k.AsExpression || node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression) return typeUnderAny(mod, (node as Ast.AsExpression).expression, depth);
  if (node.kind === k.ElementAccessExpression) return itemOf(mod, typeUnderAny(mod, (node as Ast.ElementAccessExpression).expression, depth));
  const declaration = node.kind === k.Identifier ? declarationOf(mod, node) : node.kind === k.ObjectBindingPattern ? node.parent : undefined;
  if (declaration?.getSourceFile() !== mod.sourceFile) return undefined;
  if (declaration.kind === k.Parameter) return calledWith(mod, declaration as Ast.ParameterDeclaration, depth);
  if (declaration.kind !== k.VariableDeclaration) return undefined;
  const { initializer, parent } = declaration as Ast.VariableDeclaration;
  if (initializer) return typeUnderAny(mod, initializer, depth);
  const loop = parent?.parent;
  return loop?.kind === k.ForOfStatement ? itemOf(mod, typeUnderAny(mod, (loop as Ast.ForOfStatement).expression, depth)) : undefined;
}

/** What the call a function is written in calls it with, by the type of its place: an item of the list for `tabs.map((tab: any) => ...)`. */
function calledWith(mod: ModuleAnalysis, parameter: Ast.ParameterDeclaration, depth: number): Sync.Type | undefined {
  const k = mod.kind;
  const fn = parameter.parent as Ast.ArrowFunction;
  if (!isFunctionLiteral(mod, fn)) return undefined;
  const at = fn.parameters.indexOf(parameter);
  const place = mod.checker.getContextualType(fn);
  const signature = place && mod.facts.callSignaturesOf(withoutNullish(mod, place))[0];
  const type = signature && at < signature.parameters.length ? mod.facts.parameterType(signature, at) : undefined;
  if (type && !type.isTypeParameter() && !hidden(mod, withoutNullish(mod, type))) return type;
  // `(tabs as any[]).map((tab) => ...)`, `Children.map(tabs, (tab: any) => ...)`: an item of what the list was.
  if (at !== 0 || fn.parent?.kind !== k.CallExpression) return undefined;
  const { expression, arguments: args } = fn.parent as Ast.CallExpression;
  const callee = skipOuter(mod, expression);
  const list = args[0] !== fn ? args[0] : callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).expression : undefined;
  return list && itemOf(mod, typeUnderAny(mod, list, depth));
}

function itemOf(mod: ModuleAnalysis, type: Sync.Type): Sync.Type | undefined {
  return mod.facts.isList(type) ? listItemTypes(mod, type)[0] : undefined;
}
