/**
 * The functions a call returns (`returnedFunctions`): a factory's, a wrapper's, a hook's, one per return, and whether
 * a call only passes on what it is given.
 */
import type { Passed } from '../analysis-results.ts';
import type { FnNode } from '../analysis-types.ts';
import { CALLS_DEEP, FOLLOWING } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { LoadedComponents } from './loaded-components.ts';

export abstract class ReturnedFunctions extends LoadedComponents {
  /** The functions of the project being followed into for what they return (see `returnedFunctions`), outermost first. */
  private returnChain: FnNode[] = [];
  /** What each call returns (see `returnedFunctions`), or `FOLLOWING` while it is being found. */
  private returnedByCall = new Map<string, (Passed & { unknown?: Ast.Node }) | undefined | typeof FOLLOWING>();

  /**
   * Whether `callbacksIn` follows what a call returns past `CALLS_DEEP`: a call of functions of the project none of which
   * is already being followed (`returnChain`), so the chain is as long as the source writes it and has no cycle. (A
   * thousand functions deep is taken for generated code: not followed, and the call is named as one that is not.)
   */
  protected newOnChain(call: Ast.CallExpression): boolean {
    if (this.returnChain.length >= 1024 || this.isExternalCall(call)) return false;
    const bodies = this.calleeBodies(call);
    return bodies.length > 0 && bodies.every((body) => !this.returnChain.some((other) => same(other, body)));
  }

  /** What one function a call runs returns, for `returnedFunctions`. */
  private returnedOf(call: Ast.CallExpression, body: FnNode, out: Passed & { unknown?: Ast.Node }, depth: number): void {
    const returned = this.returnedExpressions(body);
    if (!returned) {
      out.unknown ??= call;
      return;
    }
    for (const value of this.returnedLeaves(returned)) {
      const inner = this.skipOuter(value);
      if (this.isFunctionLiteral(inner)) {
        // `return (todo) => todo.text`: a function with fragments of its own, named after the function returning it (see `returnedName`).
        if (this.returnedName(inner as FnNode)) out.fns.push(inner as FnNode);
        else out.unknown ??= call;
        continue;
      }
      // `return x` of a parameter (`identity(DoneWidget)`, also of a function of another module): what this call passes for it.
      const passed = this.passedFor(call, body, inner);
      if (passed !== undefined) {
        if (passed === 'unknown') out.unknown ??= call;
        else for (const each of passed) this.callbacksIn(each, out, depth + 1);
        continue;
      }
      const before = out.fns.length + out.params.length;
      this.callbacksIn(value, out, depth + 1);
      // A value whose type says nothing of calls (a type parameter, `any`) the compiler follows to no function: not none.
      const { TypeFlags } = this.host.backend.sync;
      if (!out.unknown && out.fns.length + out.params.length === before &&
          this.typeAt(inner).flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) out.unknown = call;
    }
  }

  /**
   * The functions a call may return, for `callbacksIn`: of a function of the project, what
   * it returns where that is a function named in the project (`return done ? DoneWidget :
   * TextWidget`; a function written in the return has no name of its own, so it is
   * `unknown`); of a library function handed a function, that function when the call's
   * value may be it (`memo(Item)`, `useCallback(f)`), or what it returns when the library
   * calls it for the value (`useMemo(() => widgets[kind], [kind])`). Undefined for a call
   * of a library function that is handed none.
   */
  protected returnedFunctions(call: Ast.CallExpression, depth: number): (Passed & { unknown?: Ast.Node }) | undefined {
    // Each call once (`returnedByCall`): a ring of functions that return each other's results (`p0()` returning `p1()`
    // or `p2()`, ...) was followed once per path through it, and grew with 2 to the number of them. A call reached
    // again while what it returns is being found returns what it returns itself: what it may be cannot be told, as a
    // recursion found when followed to `CALLS_DEEP` (the error says so at the call).
    const key = keyOf(call);
    if (this.returnedByCall.has(key)) {
      const known = this.returnedByCall.get(key);
      return known === FOLLOWING ? { fns: [], params: [], unknown: call } : known;
    }
    this.returnedByCall.set(key, FOLLOWING);
    let found: (Passed & { unknown?: Ast.Node }) | undefined;
    try {
      found = this.returnedFunctionsOnce(call, depth);
    } finally {
      this.returnedByCall.set(key, found);
    }
    return found;
  }
  private returnedFunctionsOnce(call: Ast.CallExpression, depth: number): (Passed & { unknown?: Ast.Node }) | undefined {
    const k = this.kind;
    const out: Passed & { unknown?: Ast.Node } = { fns: [], params: [] };
    if (!this.isExternalCall(call)) {
      const bodies = this.calleeBodies(call);
      if (!bodies.length) return undefined;
      for (const body of bodies) {
        this.returnChain.push(body);
        try {
          this.returnedOf(call, body, out, depth);
        } finally {
          this.returnChain.pop();
        }
      }
      return out;
    }
    for (const arg of call.arguments) {
      const value = this.skipOuter(arg);
      if (!this.isFunctionLiteral(value) && !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).length) continue;
      if (!this.makesFunction(value)) return this.passesThrough(value, call) ? this.callbacksIn(value, out, depth + 1) : { ...out, unknown: call };
      if (!this.isFunctionLiteral(value)) return { ...out, unknown: call };
      const returned = this.returnedExpressions(value as FnNode);
      if (!returned) return { ...out, unknown: call };
      for (const inner of returned) this.callbacksIn(inner, out, depth + 1);
      return out;
    }
    return undefined;
  }

  /** The values returned expressions may be: both branches of a conditional, both sides of `??` and `||`, the right of `&&`. */
  protected returnedLeaves(returned: readonly Ast.Node[]): Ast.Node[] {
    const k = this.kind;
    const out: Ast.Node[] = [];
    const walk = (value: Ast.Node, depth: number): void => {
      const node = this.skipOuter(value);
      if (depth < 8 && node.kind === k.ConditionalExpression) {
        walk((node as Ast.ConditionalExpression).whenTrue, depth + 1);
        walk((node as Ast.ConditionalExpression).whenFalse, depth + 1);
        return;
      }
      const operator = node.kind === k.BinaryExpression ? (node as Ast.BinaryExpression).operatorToken.kind : undefined;
      if (depth < 8 && (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken)) {
        if (operator !== k.AmpersandAmpersandToken) walk((node as Ast.BinaryExpression).left, depth + 1);
        walk((node as Ast.BinaryExpression).right, depth + 1);
        return;
      }
      out.push(value);
    };
    for (const value of returned) walk(value, 0);
    return out;
  }

  /**
   * For `returnedFunctions`: what `call` passes for the parameter of `fn` that `returned` names
   * (`x` of `return x`), and the parameter's default when it may pass undefined there (none, or
   * `flag ? undefined : read`): empty for neither. `unknown` for a parameter it may not hold as
   * passed: a rest or a pattern, a spread argument, or one `fn` assigns. Undefined when
   * `returned` names no parameter of `fn`.
   */
  private passedFor(call: Ast.CallExpression, fn: FnNode, returned: Ast.Node): readonly Ast.Node[] | 'unknown' | undefined {
    const k = this.kind;
    if (returned.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(returned);
    if (declaration?.kind !== k.Parameter || !same(declaration.parent, fn)) return undefined;
    const parameter = declaration as Ast.ParameterDeclaration;
    const index = fn.parameters.findIndex((other) => same(other, parameter));
    if (parameter.dotDotDotToken || parameter.name.kind !== k.Identifier) return 'unknown';
    const name = (parameter.name as Ast.Identifier).text;
    let assigned = false;
    const visit = (node: Ast.Node): void => {
      if (assigned) return;
      const target = this.isAssignment(node) ? node.left
        : node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression ? (node as Ast.PrefixUnaryExpression).operand : undefined;
      if (target && this.skipOuter(target).kind === k.Identifier && (this.skipOuter(target) as Ast.Identifier).text === name) assigned = true;
      else node.forEachChild(visit);
    };
    if (fn.body) visit(fn.body);
    if (assigned) return 'unknown';
    const args = call.arguments.slice(0, index + 1);
    if (args.some((arg) => arg.kind === k.SpreadElement)) return 'unknown';
    const arg = call.arguments[index];
    const initializer = parameter.initializer;
    if (!arg) return initializer ? [initializer] : [];
    return initializer && this.mayBeUndefined(arg) ? [arg, initializer] : [arg];
  }

  /** Whether a value may be undefined (its type says so, or says nothing): an argument that leaves a parameter its default. */
  private mayBeUndefined(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(node);
    const flags = TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter;
    if (type.flags & flags) return true;
    return !!(type.flags & TypeFlags.Union) && (type as Sync.UnionOrIntersectionType).getTypes().some((member) => !!(member.flags & flags));
  }

  /**
   * Whether what a library call returns may be the function it is handed, called as that is
   * (`memo(Item)`, `forwardRef((props, ref) => ...)`, `useCallback(f)`): it takes what the
   * function takes first. Not `lazy(() => import('./Item'))`, whose loader takes no props.
   */
  protected passesThrough(fn: Ast.Node, call: Ast.CallExpression): boolean {
    const made = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(call)));
    const given = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(fn)));
    if (!made.length || !given.length) return false;
    return made.some((result) => given.some((signature) => {
      const takes = result.parameters.length > 0;
      if (takes !== signature.parameters.length > 0) return false;
      if (!takes) return true;
      return this.checker.isTypeAssignableTo(this.facts.parameterType(result, 0), this.facts.parameterType(signature, 0));
    }));
  }

  /** Whether a function returns a function (`() => widgets[kind]` for `useMemo`): what a library makes of it is what it returns, not the function itself. */
  protected makesFunction(fn: Ast.Node): boolean {
    return this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(fn))).some((signature) =>
      this.facts.callSignaturesOf(this.withoutNullish(this.checker.getReturnTypeOfSignature(signature))).length > 0);
  }

  /** The call or `new` a `const` is initialized with, for a message that names where its value comes from. */
  protected madeBy(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || !this.isConstName((declaration as Ast.VariableDeclaration).name)) return undefined;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    const inner = initializer && this.skipOuter(initializer);
    return inner && (inner.kind === k.CallExpression || inner.kind === k.NewExpression) ? inner : undefined;
  }
}
