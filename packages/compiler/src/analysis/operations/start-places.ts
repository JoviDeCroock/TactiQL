/**
 * Where a query may start: in a component or hook, at module level, not in a loop or an event handler that renders.
 */
import type { Ast } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { same } from '../../shared/node-keys.ts';
import { ExecutorCalls } from './executor-calls.ts';

export abstract class StartPlaces extends ExecutorCalls {
  /** The name node a function is declared by: its own, or the variable it initializes. */
  protected ownNameNode(fn: Ast.Node): Ast.Identifier | undefined {
    const k = this.kind;
    if ((fn.kind === k.FunctionDeclaration || fn.kind === k.FunctionExpression) && (fn as Ast.FunctionDeclaration).name) return (fn as Ast.FunctionDeclaration).name;
    let holder: Ast.Node = fn;
    while (holder.parent && (holder.parent.kind === k.ParenthesizedExpression || holder.parent.kind === k.AsExpression ||
      holder.parent.kind === k.SatisfiesExpression)) holder = holder.parent;
    const declaration = holder.parent?.kind === k.VariableDeclaration ? (holder.parent as Ast.VariableDeclaration) : undefined;
    return declaration?.name.kind === k.Identifier ? (declaration.name as Ast.Identifier) : undefined;
  }

  /** The name a function has of its own (a declaration's, or the variable it initializes); undefined for a callback. */
  private ownName(fn: Ast.Node): string | undefined {
    const k = this.kind;
    let name: string | undefined;
    if ((fn.kind === k.FunctionDeclaration || fn.kind === k.FunctionExpression) && (fn as Ast.FunctionDeclaration).name) {
      name = (fn as Ast.FunctionDeclaration).name!.text;
    } else if (fn.kind === k.MethodDeclaration) {
      name = this.nameOfProperty((fn as Ast.MethodDeclaration).name);
    } else if (fn.kind === k.ArrowFunction || fn.kind === k.FunctionExpression) {
      let holder: Ast.Node = fn;
      while (holder.parent && (holder.parent.kind === k.ParenthesizedExpression || holder.parent.kind === k.AsExpression ||
        holder.parent.kind === k.SatisfiesExpression)) holder = holder.parent;
      const declaration = holder.parent?.kind === k.VariableDeclaration ? (holder.parent as Ast.VariableDeclaration) : undefined;
      if (declaration?.name.kind === k.Identifier) name = (declaration.name as Ast.Identifier).text;
    }
    return name;
  }

  /** Whether a function's own name says it runs while rendering: a component's, or a hook's. */
  private rendersByName(name: string): boolean {
    return /^[A-Z]/.test(name) || /^use([A-Z0-9_$]|$)/.test(name);
  }

  /**
   * `startQuery()` and `startPages()` are hooks. In a named function that is neither a
   * component (a capitalized name) nor a hook (`use...`) and that this module calls
   * outside of rendering (in an event handler, an effect, at the top level), the call
   * compiles and then fails at runtime with an invalid hook call: said as a warning,
   * with what to use instead. Such a function called while rendering works, so it is
   * left alone, and so are callbacks.
   */
  protected checkHookPlace(call: Ast.CallExpression, entry: string): void {
    const k = this.kind;
    let fn: Ast.Node | undefined = call.parent;
    while (fn && !this.isFunctionBoundary(fn)) fn = fn.parent;
    if (!fn) return;
    const name = this.ownName(fn);
    if (!name || this.rendersByName(name)) return;
    // Where this module calls it: outside of rendering when the call is at the top level, or
    // in a function without a name of its own (a handler) inside a component or hook.
    let outside: Ast.Node | undefined;
    const visit = (node: Ast.Node) => {
      if (outside) return;
      if (node.kind === k.CallExpression) {
        const callee = this.skipOuter((node as Ast.CallExpression).expression);
        if (callee.kind === k.Identifier && (callee as Ast.Identifier).text === name && same(this.declarationOf(callee) ?? callee, this.declaringNode(fn!))) {
          let around: Ast.Node | undefined = node.parent;
          while (around && !this.isFunctionBoundary(around)) around = around.parent;
          const caller = around && this.ownName(around);
          if (!around || (!caller && this.insideRendering(around))) outside = node;
        }
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    if (!outside) return;
    this.report('warning', codes.queryOutsideComponent, call,
      `${entry}() is a hook, and "${name}" is neither a component (a capitalized name) nor a hook (a name that starts with use), ` +
      `and it is called outside of rendering (${this.host.position(outside)}), where it fails at runtime with an invalid hook call. ` +
      `Rename it to use${name[0]!.toUpperCase()}${name.slice(1)} and call it while rendering; to load data outside of rendering, define ` +
      'the query with defineQuery() and run it with connect(client): api.fetch(definition, arg).');
  }

  /** The node a function's name is declared by: the variable for `const f = () => ...`. */
  private declaringNode(fn: Ast.Node): Ast.Node {
    let holder: Ast.Node = fn;
    while (holder.parent && (holder.parent.kind === this.kind.ParenthesizedExpression || holder.parent.kind === this.kind.AsExpression ||
      holder.parent.kind === this.kind.SatisfiesExpression)) holder = holder.parent;
    return holder.parent?.kind === this.kind.VariableDeclaration ? holder.parent : fn;
  }

  /** Whether a function without a name of its own is nested in a component or a hook (an event handler, an effect). */
  private insideRendering(fn: Ast.Node): boolean {
    for (let node = fn.parent; node; node = node.parent) {
      if (!this.isFunctionBoundary(node)) continue;
      const name = this.ownName(node);
      if (name) return this.rendersByName(name);
    }
    return false;
  }
}
