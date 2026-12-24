/**
 * What runs between the start of a query and a read of it: loops, render, effects, and callbacks a call runs now or
 * later.
 */
import type { FieldSite, WriteRule } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { EFFECT_HOOKS } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { same } from '../../shared/node-keys.ts';
import { FieldSites } from './field-sites.ts';

export abstract class RunOrder extends FieldSites {
  /** The name a callee is declared with, through imports and re-exports under another name (`useState as state`), namespaces (`R.state`), keys (`R['state']`, `R[key]`) and `const` aliases (see `calleeTarget`) (in `SettledBindings`). */
  protected abstract hookName(callee: Ast.Node): string | undefined;

  /**
   * The writes that may run between the start of a query and a read: those of the
   * function that starts it, and for a binding declared outside it, those of the
   * function or module that declares it.
   */
  protected windowSites(roots: ReadonlySet<string>, boundary: Ast.Node | undefined): readonly FieldSite[] {
    const region = boundary ?? this.sourceFile;
    const own = this.fieldSitesIn(region).sites;
    if (!boundary) return own;
    const scopes: Ast.Node[] = [];
    for (const root of roots) {
      const declaration = this.rootDeclarations.get(root);
      if (!declaration) continue;
      const scope = declaration.getSourceFile().fileName !== this.file ? this.sourceFile : this.scopeNode(declaration);
      if (!same(scope, boundary) && within(boundary, scope) && !scopes.some((other) => same(other, scope))) scopes.push(scope);
    }
    if (!scopes.length) return own;
    return [...own, ...scopes.flatMap((scope) => this.fieldSitesIn(scope, boundary).sites)];
  }

  /** The function a declaration is local to, or its module. */
  protected scopeNode(declaration: Ast.Node): Ast.Node {
    let scope: Ast.Node = declaration;
    while (scope.parent && !this.isFunctionBoundary(scope.parent)) scope = scope.parent;
    return scope.parent ?? scope;
  }

  /** Whether a node is in a loop inside `boundary`, so that it may run again after what follows it. */
  protected inLoop(node: Ast.Node, boundary: Ast.Node): boolean {
    const k = this.kind;
    for (let parent = node.parent; parent && !same(parent, boundary); parent = parent.parent) {
      if (parent.kind === k.ForStatement || parent.kind === k.ForInStatement || parent.kind === k.ForOfStatement ||
          parent.kind === k.WhileStatement || parent.kind === k.DoStatement) return true;
    }
    return false;
  }

  /**
   * Whether the function made in `boundary` that `site` is in cannot have run by the
   * time of `read`: it is not used before it (`const onClick = () => ...` handed out in
   * what is returned), so nothing can call it in between.
   */
  protected unusedBefore(site: Ast.Node, boundary: Ast.Node, read: Ast.Node, rule: WriteRule): boolean {
    const k = this.kind;
    let top: Ast.Node | undefined;
    for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
      // A class's methods run on its instances, wherever they are.
      if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) return false;
      if (this.isFunctionBoundary(node)) top = node;
    }
    if (!top) return false;
    let holder: Ast.Node = top;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    // `el.onclick = () => ...`: assigning a function does not run it. For an argument, what
    // may run it later is out of sight, for the development check; a guard stays wary.
    const assigned = holder.parent && this.isAssignment(holder.parent) && same(holder.parent.right, holder) &&
      holder.parent.operatorToken.kind === k.EqualsToken && this.skipOuter(holder.parent.left).kind !== k.Identifier;
    if (assigned && rule === 'argument') return true;
    const variable = holder.parent?.kind === k.VariableDeclaration && same((holder.parent as Ast.VariableDeclaration).initializer, holder)
      ? holder.parent as Ast.VariableDeclaration
      : undefined;
    const name = top.kind === k.FunctionDeclaration ? (top as Ast.FunctionDeclaration).name
      : variable && variable.name.kind === k.Identifier && this.isConstName(variable.name) ? variable.name
      : undefined;
    if (!name) return top.pos >= read.end && !variable;
    const symbol = this.symbolAt(name);
    if (!symbol) return false;
    return this.referencesTo(symbol).every((handle) => {
      const reference = handle.resolve();
      return !reference || same(reference, name) || (reference.pos >= read.end && same(this.functionOf(reference), boundary));
    });
  }

  /** Whether a write is an assignment to a signal's value (`count.value = 1`, `count.value++`). */
  protected isSignalWrite(site: FieldSite): boolean {
    const k = this.kind;
    if (!site.receiver || site.inner) return false;
    const at = site.at;
    const written = this.isAssignment(at) ? at.left
      : at.kind === k.PrefixUnaryExpression || at.kind === k.PostfixUnaryExpression ? (at as Ast.PrefixUnaryExpression).operand
      : undefined;
    const target = written && this.skipOuter(written);
    return !!target && target.kind === k.PropertyAccessExpression && same((target as Ast.PropertyAccessExpression).expression, site.receiver) &&
      this.isSignalMember((target as Ast.PropertyAccessExpression).name);
  }

  /** Whether `node` runs while `boundary` renders: in it, or in callbacks called right away there. */
  protected inRender(node: Ast.Node, boundary: Ast.Node): boolean {
    for (let parent = node.parent; parent && !same(parent, boundary); parent = parent.parent) {
      if (this.isFunctionBoundary(parent)) {
        const now = this.runsNow(parent);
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
  protected runsAfterRender(site: Ast.Node, boundary: Ast.Node): boolean {
    const k = this.kind;
    let top: Ast.Node | undefined;
    for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
      if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) return false;
      if (this.isFunctionBoundary(node)) top = node;
    }
    if (!top || !this.isFnNode(top)) return false;
    const handedOut = (value: Ast.Node): Ast.Node | undefined => {
      let holder = value;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const parent = holder.parent;
      if (parent?.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) return parent;
      if (parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], holder)) {
        const hook = this.hookName((parent as Ast.CallExpression).expression) ?? '';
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
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const call = holder.parent;
      if (call?.kind === k.CallExpression && same((call as Ast.CallExpression).arguments[0], holder) &&
          this.hookName((call as Ast.CallExpression).expression) === 'useCallback') value = call;
    }
    const name = top.kind === k.FunctionDeclaration ? (top as Ast.FunctionDeclaration).name : this.variableHolding(value);
    if (!name) return false;
    const symbol = this.symbolAt(name);
    if (!symbol) return false;
    const references = this.referencesTo(symbol).map((handle) => handle.resolve());
    return references.every((reference) => !!reference && (same(reference, name) || !!handedOut(reference)));
  }
}
