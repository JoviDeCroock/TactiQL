/**
 * What runs between the start of a query and a read of it: loops, render, effects, and callbacks a call runs now or
 * later.
 */
import type { FieldSite, WriteRule } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { EFFECT_HOOKS } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { fieldSitesIn, runsNow, variableHolding } from './field-sites.ts';
import { isFnNode, isFunctionBoundary, isWrapper, skipOuter } from '../syntax-helpers.ts';
import { isAssignment, isConstName } from '../bindings/assignments.ts';
import { symbolAt, symbolReferences } from '../checker-access.ts';
import { functionOf } from '../fragment-arguments.ts';
import { hookName, isSignalMember } from '../returns/settled-bindings.ts';

/**
 * The writes that may run between the start of a query and a read: those of the
 * function that starts it, and for a binding declared outside it, those of the
 * function or module that declares it.
 */
export function windowSites(mod: ModuleAnalysis, roots: ReadonlySet<string>, boundary: Ast.Node | undefined): readonly FieldSite[] {
  const region = boundary ?? mod.sourceFile;
  const own = fieldSitesIn(mod, region).sites;
  if (!boundary) return own;
  const scopes: Ast.Node[] = [];
  for (const root of roots) {
    const declaration = mod.rootDeclarations.get(root);
    if (!declaration) continue;
    const scope = declaration.getSourceFile().fileName !== mod.file ? mod.sourceFile : scopeNode(mod, declaration);
    if (!same(scope, boundary) && within(boundary, scope) && !scopes.some((other) => same(other, scope))) scopes.push(scope);
  }
  if (!scopes.length) return own;
  return [...own, ...scopes.flatMap((scope) => fieldSitesIn(mod, scope, boundary).sites)];
}

/** The function a declaration is local to, or its module. */
export function scopeNode(mod: ModuleAnalysis, declaration: Ast.Node): Ast.Node {
  let scope: Ast.Node = declaration;
  while (scope.parent && !isFunctionBoundary(mod, scope.parent)) scope = scope.parent;
  return scope.parent ?? scope;
}

/** Whether a node is in a loop inside `boundary`, so that it may run again after what follows it. */
export function inLoop(mod: ModuleAnalysis, node: Ast.Node, boundary: Ast.Node): boolean {
  for (let parent = node.parent; parent && !same(parent, boundary); parent = parent.parent) if (isLoop(mod, parent)) return true;
  return false;
}

export function isLoop(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  return node.kind === k.ForStatement || node.kind === k.ForInStatement || node.kind === k.ForOfStatement || node.kind === k.WhileStatement || node.kind === k.DoStatement;
}

/**
 * Whether the function made in `boundary` that `site` is in cannot have run by the
 * time of `read`: it is not used before it (`const onClick = () => ...` handed out in
 * what is returned), so nothing can call it in between.
 */
export function unusedBefore(mod: ModuleAnalysis, site: Ast.Node, boundary: Ast.Node, read: Ast.Node, rule: WriteRule): boolean {
  const k = mod.kind;
  let top: Ast.Node | undefined;
  for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
    // A class's methods run on its instances, wherever they are.
    if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) return false;
    if (isFunctionBoundary(mod, node)) top = node;
  }
  if (!top) return false;
  let holder: Ast.Node = top;
  while (holder.parent && isWrapper(mod, holder.parent)) holder = holder.parent;
  // `el.onclick = () => ...`: assigning a function does not run it. For an argument, what
  // may run it later is out of sight, for the development check; a guard stays wary.
  const assigned = holder.parent && isAssignment(mod, holder.parent) && same(holder.parent.right, holder) &&
    holder.parent.operatorToken.kind === k.EqualsToken && skipOuter(mod, holder.parent.left).kind !== k.Identifier;
  if (assigned && rule === 'argument') return true;
  const variable = holder.parent?.kind === k.VariableDeclaration && same((holder.parent as Ast.VariableDeclaration).initializer, holder)
    ? holder.parent as Ast.VariableDeclaration
    : undefined;
  const name = top.kind === k.FunctionDeclaration ? (top as Ast.FunctionDeclaration).name
    : variable && variable.name.kind === k.Identifier && isConstName(mod, variable.name) ? variable.name
    : undefined;
  if (!name) return top.pos >= read.end && !variable;
  const symbol = symbolAt(mod, name);
  if (!symbol) return false;
  return symbolReferences(mod, symbol).every((handle) => {
    const reference = handle.resolve();
    return !reference || same(reference, name) || (reference.pos >= read.end && same(functionOf(mod, reference), boundary));
  });
}

/** Whether a write is an assignment to a signal's value (`count.value = 1`, `count.value++`). */
export function isSignalWrite(mod: ModuleAnalysis, site: FieldSite): boolean {
  const k = mod.kind;
  if (!site.receiver || site.inner) return false;
  const at = site.at;
  const written = isAssignment(mod, at) ? at.left
    : at.kind === k.PrefixUnaryExpression || at.kind === k.PostfixUnaryExpression ? (at as Ast.PrefixUnaryExpression).operand
    : undefined;
  const target = written && skipOuter(mod, written);
  return !!target && target.kind === k.PropertyAccessExpression && same((target as Ast.PropertyAccessExpression).expression, site.receiver) &&
    isSignalMember(mod, (target as Ast.PropertyAccessExpression).name);
}

/** Whether `node` runs while `boundary` renders: in it, or in callbacks called right away there. */
export function inRender(mod: ModuleAnalysis, node: Ast.Node, boundary: Ast.Node): boolean {
  for (let parent = node.parent; parent && !same(parent, boundary); parent = parent.parent) {
    if (isFunctionBoundary(mod, parent)) {
      const now = runsNow(mod, parent);
      if (!now || now === 'never') return false;
    }
  }
  return true;
}

/**
 * Whether the function made in `boundary` that `site` is in only runs after rendering:
 * it is given to JSX (`onClick={() => ...}`: an element calls it on an event, a child
 * component when it renders, after `boundary` returned) or to an effect, directly, in
 * `useCallback`, or through a `const` used only there.
 */
export function runsAfterRender(mod: ModuleAnalysis, site: Ast.Node, boundary: Ast.Node): boolean {
  const k = mod.kind;
  let top: Ast.Node | undefined;
  for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
    if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) return false;
    if (isFunctionBoundary(mod, node)) top = node;
  }
  if (!top || !isFnNode(mod, top)) return false;
  const handedOut = (value: Ast.Node): Ast.Node | undefined => {
    let holder = value;
    while (holder.parent && isWrapper(mod, holder.parent)) holder = holder.parent;
    const parent = holder.parent;
    if (parent?.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) return parent;
    if (parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], holder)) {
      const hook = hookName(mod, (parent as Ast.CallExpression).expression) ?? '';
      if (EFFECT_HOOKS.has(hook)) return parent;
      if (hook === 'useCallback') return handedOut(parent);
    }
    return undefined;
  };
  if (handedOut(top)) return true;
  // `const onClick = () => ...` (or `useCallback(...)`), used only where it is handed out.
  let value: Ast.Node = top;
  if (top.kind !== k.FunctionDeclaration) {
    let holder: Ast.Node = top;
    while (holder.parent && isWrapper(mod, holder.parent)) holder = holder.parent;
    const call = holder.parent;
    if (call?.kind === k.CallExpression && same((call as Ast.CallExpression).arguments[0], holder) &&
        hookName(mod, (call as Ast.CallExpression).expression) === 'useCallback') value = call;
  }
  const name = top.kind === k.FunctionDeclaration ? (top as Ast.FunctionDeclaration).name : variableHolding(mod, value);
  if (!name) return false;
  const symbol = symbolAt(mod, name);
  if (!symbol) return false;
  const references = symbolReferences(mod, symbol).map((handle) => handle.resolve());
  return references.every((reference) => !!reference && (same(reference, name) || !!handedOut(reference)));
}

