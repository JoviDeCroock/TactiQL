/**
 * The functions a call returns (`returnedFunctions`): a factory's, a wrapper's, a hook's, one per return, and whether
 * a call only passes on what it is given.
 */
import type { Passed } from '../analysis-results.ts';
import type { FnNode } from '../analysis-types.ts';
import { FOLLOWING } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isExternalCall } from '../spreads/actions.ts';
import { calleeBodies } from '../fragment-arguments.ts';
import { returnedExpressions } from '../spreads/returned-items.ts';
import { isFunctionLiteral, skipOuter } from '../syntax-helpers.ts';
import { returnedName } from '../module-syntax.ts';
import { callbacksIn } from './bound-callbacks.ts';
import { declarationOf, typeAt } from '../checker-access.ts';
import { withoutNullish } from './expected-types.ts';
import { isAssignment, isConstName } from '../bindings/assignments.ts';

/**
 * Whether `callbacksIn` follows what a call returns past `CALLS_DEEP`: a call of functions of the project none of which
 * is already being followed (`returnChain`), so the chain is as long as the source writes it and has no cycle. (A
 * thousand functions deep is taken for generated code: not followed, and the call is named as one that is not.)
 */
export function newOnChain(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  if (mod.returnChain.length >= 1024 || isExternalCall(mod, call)) return false;
  const bodies = calleeBodies(mod, call);
  return bodies.length > 0 && bodies.every((body) => !mod.returnChain.some((other) => same(other, body)));
}

/** What one function a call runs returns, for `returnedFunctions`. */
function returnedOf(mod: ModuleAnalysis, call: Ast.CallExpression, body: FnNode, out: Passed & { unknown?: Ast.Node }, depth: number): void {
  const returned = returnedExpressions(mod, body);
  if (!returned) {
    out.unknown ??= call;
    return;
  }
  for (const value of returnedLeaves(mod, returned)) {
    const inner = skipOuter(mod, value);
    if (isFunctionLiteral(mod, inner)) {
      // `return (todo) => todo.text`: a function with fragments of its own, named after the function returning it (see `returnedName`).
      if (returnedName(mod, inner as FnNode)) out.fns.push(inner as FnNode);
      else out.unknown ??= call;
      continue;
    }
    // `return x` of a parameter (`identity(DoneWidget)`, also of a function of another module): what this call passes for it.
    const passed = passedFor(mod, call, body, inner);
    if (passed !== undefined) {
      if (passed === 'unknown') out.unknown ??= call;
      else for (const each of passed) callbacksIn(mod, each, out, depth + 1);
      continue;
    }
    const before = out.fns.length + out.params.length;
    callbacksIn(mod, value, out, depth + 1);
    // A value whose type says nothing of calls (a type parameter, `any`) the compiler follows to no function: not none.
    const { TypeFlags } = mod.host.backend.sync;
    if (!out.unknown && out.fns.length + out.params.length === before &&
        typeAt(mod, inner).flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) out.unknown = call;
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
export function returnedFunctions(mod: ModuleAnalysis, call: Ast.CallExpression, depth: number): (Passed & { unknown?: Ast.Node }) | undefined {
  // Each call once (`returnedByCall`): a ring of functions that return each other's results (`p0()` returning `p1()`
  // or `p2()`, ...) was followed once per path through it, and grew with 2 to the number of them. A call reached
  // again while what it returns is being found returns what it returns itself: what it may be cannot be told, as a
  // recursion found when followed to `CALLS_DEEP` (the error says so at the call).
  const key = keyOf(call);
  if (mod.returnedByCall.has(key)) {
    const known = mod.returnedByCall.get(key);
    return known === FOLLOWING ? { fns: [], params: [], unknown: call } : known;
  }
  mod.returnedByCall.set(key, FOLLOWING);
  let found: (Passed & { unknown?: Ast.Node }) | undefined;
  try {
    found = returnedFunctionsOnce(mod, call, depth);
  } finally {
    mod.returnedByCall.set(key, found);
  }
  return found;
}
function returnedFunctionsOnce(mod: ModuleAnalysis, call: Ast.CallExpression, depth: number): (Passed & { unknown?: Ast.Node }) | undefined {
  const out: Passed & { unknown?: Ast.Node } = { fns: [], params: [] };
  if (!isExternalCall(mod, call)) {
    const bodies = calleeBodies(mod, call);
    if (!bodies.length) return undefined;
    for (const body of bodies) {
      mod.returnChain.push(body);
      try {
        returnedOf(mod, call, body, out, depth);
      } finally {
        mod.returnChain.pop();
      }
    }
    return out;
  }
  for (const arg of call.arguments) {
    const value = skipOuter(mod, arg);
    if (!isFunctionLiteral(mod, value) && !mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, value))).length) continue;
    if (!makesFunction(mod, value)) return passesThrough(mod, value, call) ? callbacksIn(mod, value, out, depth + 1) : { ...out, unknown: call };
    if (!isFunctionLiteral(mod, value)) return { ...out, unknown: call };
    const returned = returnedExpressions(mod, value as FnNode);
    if (!returned) return { ...out, unknown: call };
    for (const inner of returned) callbacksIn(mod, inner, out, depth + 1);
    return out;
  }
  return undefined;
}

/** The values returned expressions may be: both branches of a conditional, both sides of `??` and `||`, the right of `&&`. */
export function returnedLeaves(mod: ModuleAnalysis, returned: readonly Ast.Node[]): Ast.Node[] {
  const k = mod.kind;
  const out: Ast.Node[] = [];
  const walk = (value: Ast.Node, depth: number): void => {
    const node = skipOuter(mod, value);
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
function passedFor(mod: ModuleAnalysis, call: Ast.CallExpression, fn: FnNode, returned: Ast.Node): readonly Ast.Node[] | 'unknown' | undefined {
  const k = mod.kind;
  if (returned.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, returned);
  if (declaration?.kind !== k.Parameter || !same(declaration.parent, fn)) return undefined;
  const parameter = declaration as Ast.ParameterDeclaration;
  const index = fn.parameters.findIndex((other) => same(other, parameter));
  if (parameter.dotDotDotToken || parameter.name.kind !== k.Identifier) return 'unknown';
  const name = (parameter.name as Ast.Identifier).text;
  let assigned = false;
  const visit = (node: Ast.Node): void => {
    if (assigned) return;
    const target = isAssignment(mod, node) ? node.left
      : node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression ? (node as Ast.PrefixUnaryExpression).operand : undefined;
    if (target && skipOuter(mod, target).kind === k.Identifier && (skipOuter(mod, target) as Ast.Identifier).text === name) assigned = true;
    else node.forEachChild(visit);
  };
  if (fn.body) visit(fn.body);
  if (assigned) return 'unknown';
  const args = call.arguments.slice(0, index + 1);
  if (args.some((arg) => arg.kind === k.SpreadElement)) return 'unknown';
  const arg = call.arguments[index];
  const initializer = parameter.initializer;
  if (!arg) return initializer ? [initializer] : [];
  return initializer && mayBeUndefined(mod, arg) ? [arg, initializer] : [arg];
}

/** Whether a value may be undefined (its type says so, or says nothing): an argument that leaves a parameter its default. */
function mayBeUndefined(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const type = typeAt(mod, node);
  const flags = TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter;
  if (type.flags & flags) return true;
  return !!(type.flags & TypeFlags.Union) && (type as Sync.UnionOrIntersectionType).getTypes().some((member) => !!(member.flags & flags));
}

/**
 * Whether what a library call returns may be the function it is handed, called as that is
 * (`memo(Item)`, `forwardRef((props, ref) => ...)`, `useCallback(f)`): it takes what the
 * function takes first. Not `lazy(() => import('./Item'))`, whose loader takes no props.
 */
export function passesThrough(mod: ModuleAnalysis, fn: Ast.Node, call: Ast.CallExpression): boolean {
  const made = mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, call)));
  const given = mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, fn)));
  if (!made.length || !given.length) return false;
  return made.some((result) => given.some((signature) => {
    const takes = result.parameters.length > 0;
    if (takes !== signature.parameters.length > 0) return false;
    if (!takes) return true;
    return mod.checker.isTypeAssignableTo(mod.facts.parameterType(result, 0), mod.facts.parameterType(signature, 0));
  }));
}

/** Whether a function returns a function (`() => widgets[kind]` for `useMemo`): what a library makes of it is what it returns, not the function itself. */
export function makesFunction(mod: ModuleAnalysis, fn: Ast.Node): boolean {
  return mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, fn))).some((signature) =>
    mod.facts.callSignaturesOf(withoutNullish(mod, mod.checker.getReturnTypeOfSignature(signature))).length > 0);
}

/** The call or `new` a `const` is initialized with, for a message that names where its value comes from. */
export function madeBy(mod: ModuleAnalysis, node: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  if (node.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  if (declaration?.kind !== k.VariableDeclaration || !isConstName(mod, (declaration as Ast.VariableDeclaration).name)) return undefined;
  const initializer = (declaration as Ast.VariableDeclaration).initializer;
  const inner = initializer && skipOuter(mod, initializer);
  return inner && (inner.kind === k.CallExpression || inner.kind === k.NewExpression) ? inner : undefined;
}

