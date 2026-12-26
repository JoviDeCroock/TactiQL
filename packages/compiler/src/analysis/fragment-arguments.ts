/**
 * Parameters of a fragment function that are not schema data, and the project functions a call runs
 * (`calleeBodies`, `functionsOf`, `valueBodies`).
 */
import type { FnNode, ParamPath } from './analysis-types.ts';
import { within } from './analyze-functions.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { isExternalPath } from './builtins.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import type { ModuleAnalysis } from './module/module-analysis.ts';
import { calleeMember, isFnNode, isFunctionBoundary, isFunctionLiteral, isWrapper, skipOuter, textOf } from './syntax-helpers.ts';
import { resolve } from './resolution/traced-values.ts';
import { reassignedIn } from './writes/write-window.ts';
import { isAssignment, isConstName, writesOf } from './bindings/assignments.ts';
import { nameOfProperty } from './module-syntax.ts';
import { calleeFunction, functionFromDeclaration, functionFromExpression } from './spreads/actions.ts';
import { declarationOf, signatureOf, symbolAt, symbolReferences, typeAt } from './checker-access.ts';
import { functionsCalled, mayBeProjectFunction, valueCallees } from './callbacks/function-values.ts';
import { callbacksIn, functionsRun } from './callbacks/bound-callbacks.ts';
import { calleeTarget } from './returns/settled-bindings.ts';
import { withoutNullish } from './callbacks/expected-types.ts';
import { classMethodCall, memberImplementations } from './callbacks/member-writes.ts';
import { paramPathOf } from './callbacks/parameter-paths.ts';
import { returnedExpressions } from './spreads/returned-items.ts';
import { propertyValues } from './spreads/held-values.ts';

/** Methods of a list that call the function they are given once per item. */
const LOOP_METHODS = new Set(['map', 'forEach', 'flatMap', 'filter', 'find', 'findLast', 'findIndex', 'findLastIndex', 'some', 'every']);

// ---------------------------------------------------------------------------
// Fragment arguments: parameters of a fragment function that are not schema data
// ---------------------------------------------------------------------------

/**
 * The parameter slot of `fn` an expression purely refers to: the parameter itself, a
 * binding destructured from it, or a property path off it (`props.comments`).
 */
export function slotOf(mod: ModuleAnalysis, expression: Ast.Node, fn: FnNode): ParamPath | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression) return undefined;
  const param = resolve(mod, node).param;
  if (!param || !same(param.fn, fn)) return undefined;
  // A slot the function assigns to no longer holds what the caller passed.
  return reassignedIn(mod, fn, node) ? undefined : param;
}

/** `props.x` as written, without whitespace, comments or optional chaining. */
export function referenceText(mod: ModuleAnalysis, node: Ast.Node): string {
  return textOf(mod, node).replace(/\/\*[\s\S]*?\*\/|\/\/.*$|\s+/gm, '').replace(/\?\./g, '.');
}

/**
 * The value a `let` was last assigned before `at`, when every way to `at` runs that
 * assignment: a statement `x = value` in a block `at` is in, before it, with no other
 * assignment of `x` in between, no loop around `at` that the assignment is outside of,
 * and no assignment of `x` in another function (which may run at any time).
 */
export function assignedBefore(mod: ModuleAnalysis, declaration: Ast.VariableDeclaration, at: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  const name = declaration.name;
  if (name.kind !== k.Identifier || isConstName(mod, name) || declaration.getSourceFile() !== mod.sourceFile) return undefined;
  const writes = writesOf(mod, name);
  if (!writes.length) return undefined;
  const home = functionOf(mod, at);
  const nodes = writes.map((write) => (write.kind === 'element' ? write.source : write.kind === 'member' ? write.at : write.node));
  if (nodes.some((node) => !same(functionOf(mod, node), home))) return undefined;
  let found: { statement: Ast.Node; value: Ast.Node } | undefined;
  for (const write of writes) {
    if (write.kind !== 'value') continue;
    const assignment = write.node.parent;
    const statement = assignment?.parent;
    if (!assignment || !isAssignment(mod, assignment) || assignment.operatorToken.kind !== k.EqualsToken || statement?.kind !== k.ExpressionStatement) continue;
    const block = statement.parent;
    if (!block || statement.end > at.pos || !within(at, block) || (found && found.statement.end > statement.end)) continue;
    found = { statement, value: write.node };
  }
  if (!found) return undefined;
  const { statement } = found;
  // Another assignment between the two, or a loop around `at` inside the block.
  if (nodes.some((node) => node.pos >= statement.end && node.end <= at.pos)) return undefined;
  for (let node = at.parent; node && !same(node, statement.parent); node = node.parent) {
    if (node.kind === k.ForStatement || node.kind === k.ForInStatement || node.kind === k.ForOfStatement || node.kind === k.WhileStatement ||
        node.kind === k.DoStatement) return undefined;
  }
  return found.value;
}

/** The function a node is in (undefined: the module). */
export function functionOf(mod: ModuleAnalysis, node: Ast.Node): Ast.Node | undefined {
  for (let parent = node.parent; parent; parent = parent.parent) if (isFunctionBoundary(mod, parent)) return parent;
  return undefined;
}

/** The name a call's callee is known by: `f` in `f()`, `m` in `o.m()` and `o['m']()`. */
export function calleeName(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression): Ast.Node | undefined {
  const callee = skipOuter(mod, call.expression);
  if (callee.kind === mod.kind.Identifier) return callee;
  const member = calleeMember(mod, callee);
  return member?.name === undefined ? undefined : member.nameNode;
}

/**
 * The function a declaration runs, with its code: the function itself, the
 * implementation of an overload signature, or the function a variable or property
 * is initialized with.
 */
export function implementationOf(mod: ModuleAnalysis, declaration: Ast.Node): FnNode | undefined {
  const k = mod.kind;
  // A constructor runs like a function of its parameters (see `callWrites` of `new C(p)`).
  if (declaration.kind === k.Constructor) return (declaration as Ast.ConstructorDeclaration).body ? (declaration as unknown as FnNode) : undefined;
  if (declaration.kind === k.ClassDeclaration || declaration.kind === k.ClassExpression) {
    const own = (declaration as Ast.ClassDeclaration).members.find((member) => member.kind === k.Constructor && (member as Ast.ConstructorDeclaration).body);
    return own as FnNode | undefined;
  }
  if (isFnNode(mod, declaration)) {
    if (declaration.body) return declaration;
    if (declaration.kind !== k.FunctionDeclaration && declaration.kind !== k.MethodDeclaration) return undefined;
    // Overloads: the implementation is the declaration of the same name with a body, next to them.
    const name = declaration.name && nameOfProperty(mod, declaration.name);
    let found: FnNode | undefined;
    declaration.parent?.forEachChild((sibling) => {
      if (found || sibling.kind !== declaration.kind || !(sibling as FnNode).body) return;
      const other = (sibling as Ast.FunctionDeclaration).name;
      if (name !== undefined && other && nameOfProperty(mod, other) === name) found = sibling as FnNode;
    });
    return found;
  }
  if (declaration.kind === k.PropertyAssignment || declaration.kind === k.PropertyDeclaration) {
    const initializer = (declaration as Ast.PropertyAssignment).initializer;
    return initializer ? functionFromExpression(mod, initializer) : undefined;
  }
  return functionFromDeclaration(mod, declaration);
}

/**
 * For `calleeBodies`: the functions a name that holds a value may run (a binding of a pattern, a parameter, a `const`
 * of a value that is no function written there), when following the value finds more than one; `unknown` where it
 * cannot find each one. Undefined for any other name, or a value of one function.
 */
export function valueBodies(mod: ModuleAnalysis, name: Ast.Node): FnNode[] | 'unknown' | undefined {
  const k = mod.kind;
  const declaration = declarationOf(mod, name);
  if (!declaration) return undefined;
  // A parameter (`make` of `make: typeof makeText`): any caller may pass any function, and what this function's code does
  // (its summary) must not depend on its callers. Where the checker names a function of the project with code for it,
  // that is one of many: none is taken for it. Callbacks a call passes are followed at that call (`spreadBinders`).
  if (declaration.kind === k.Parameter) {
    const call = name.parent;
    const declared = call?.kind === k.CallExpression ? calleeFunction(mod, call as Ast.CallExpression) : undefined;
    return declared?.body && !isExternalPath(declared.getSourceFile().fileName) ? 'unknown' : undefined;
  }
  if (declaration.kind === k.VariableDeclaration) {
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    if (!initializer || isFunctionLiteral(mod, skipOuter(mod, initializer))) return undefined;
  } else if (declaration.kind !== k.BindingElement) return undefined;
  const found = functionsCalled(mod, name);
  if (found.unknown) return mayBeProjectFunction(mod, name) ? 'unknown' : undefined;
  const out: FnNode[] = [];
  const add = (fn: FnNode) => {
    const body = implementationOf(mod, fn) ?? fn;
    if (!out.some((other) => same(other, body))) out.push(body);
  };
  // (A binding of what a parameter holds: as the parameter, out of sight here.)
  if (found.params.length) return 'unknown';
  for (const fn of found.fns) add(fn);
  return out.length > 1 ? out : undefined;
}

/**
 * The project functions, with their code, a call may run: those the callee's name
 * is declared as (each of a union's members), or the one its signature resolves to.
 * Empty for code out of sight.
 */
/**
 * For `actionsOf`: the hooks a call may run. Of a name bound to a value (`valueBodies`), or a callee that does not name
 * its function (`valueCallees`), each one; otherwise the one the checker names. Empty where one is out of sight.
 */
export function hooksCalled(mod: ModuleAnalysis, call: Ast.CallExpression): FnNode[] {
  const callee = skipOuter(mod, call.expression);
  const valued = callee.kind === mod.kind.Identifier ? valueBodies(mod, callee) : undefined;
  if (valued) return valued === 'unknown' ? [] : valued;
  const values = valueCallees(mod, call);
  if (values) return values.unknown ? [] : values.fns.map((fn) => implementationOf(mod, fn) ?? fn);
  const signature = signatureOf(mod, call);
  const declaration = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
  if (!declaration || isExternalPath(declaration.path)) return [];
  const resolved = declaration.resolve();
  const hook = resolved && isFnNode(mod, resolved) ? implementationOf(mod, resolved) : undefined;
  return hook ? [hook] : [];
}

/**
 * The project functions a call may run. A call that comes back to itself while they are found (`given = given(1)`: a
 * value of the variable it calls is what it returns) gets the ones found so far, and is found again with them until
 * no more come: what calling each returns joins them, so no function it may run is left out.
 */
export function calleeBodies(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression): FnNode[] {
  const key = keyOf(call);
  const pending = mod.bodiesInProgress.get(key);
  if (pending) {
    pending.again = true;
    return pending.fns;
  }
  const entry = { fns: [] as FnNode[], again: false };
  mod.bodiesInProgress.set(key, entry);
  try {
    for (let pass = 0; ; pass++) {
      entry.again = false;
      const found = calleeBodiesOnce(mod, call);
      const grew = found.some((fn) => !entry.fns.some((known) => same(known, fn)));
      if (!entry.again || !grew || pass >= 8) return found;
      entry.fns = found;
    }
  } finally {
    mod.bodiesInProgress.delete(key);
  }
}

/** Whether a value is a call `calleeBodies` is finding the functions of: the one it is a value of (`given = given(1)`), or one around it. */
function callsItself(mod: ModuleAnalysis, value: Ast.Node, call: Ast.CallExpression | Ast.NewExpression): boolean {
  const node = skipOuter(mod, value);
  return (node.kind === mod.kind.CallExpression || node.kind === mod.kind.NewExpression) &&
    (same(node, call) || mod.bodiesInProgress.has(keyOf(node)));
}

function calleeBodiesOnce(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression): FnNode[] {
  const k = mod.kind;
  // `const run = makeHook().run; run(f)`: a const that holds what another expression names runs
  // what that may be (`functionsRun`), not the one declaration the checker names for it.
  const named = skipOuter(mod, call.expression);
  const held = call.kind === k.CallExpression && named.kind === k.Identifier ? declarationOf(mod, named) : undefined;
  if (held?.kind === k.VariableDeclaration && (held as Ast.VariableDeclaration).initializer && isConstName(mod, (held as Ast.VariableDeclaration).name)) {
    const value = skipOuter(mod, (held as Ast.VariableDeclaration).initializer!);
    if (value.kind === k.PropertyAccessExpression || value.kind === k.ElementAccessExpression) {
      const found = functionsRun(mod, value);
      return found.unknown || found.params.length ? [] : found.fns;
    }
  }
  // `make()` of `const { make } = flag ? a : b`, of a parameter typed `typeof makeA`, of `const make = flag ? makeA : makeB`:
  // a name that holds a value runs every function the value may be (the functions callers pass, for a parameter), not
  // the one its type was made from. (Where some of them cannot be followed: as before.)
  const valued = call.kind === k.CallExpression && named.kind === k.Identifier ? valueBodies(mod, named) : undefined;
  if (valued) return valued === 'unknown' ? [] : valued;
  const symbol = calleeTarget(mod, call.expression)?.symbol;
  const declarations = (symbol?.declarations ?? []).filter((handle) => !isExternalPath(handle.path));
  if (symbol && !declarations.length) return [];
  const out: FnNode[] = [];
  for (const handle of declarations) {
    const fn = handle.resolve() && implementationOf(mod, handle.resolve()!);
    if (fn && !out.some((other) => same(other, fn))) out.push(fn);
    // `let g = noop; ... g = f`: every function assigned to it; one out of sight makes the call one.
    const assigned = handle.resolve() && reassigned(mod, handle.resolve()!);
    if (assigned === 'unknown') return [];
    for (const value of assigned ?? []) {
      // `given = given(1)`: what the functions it may be return, found again once they are known (`calleeBodies`).
      if (callsItself(mod, value, call)) {
        for (const other of functionsOf(mod, value)) if (!out.some((known) => same(known, other))) out.push(other);
        continue;
      }
      const fns = functionsOf(mod, value);
      if (!fns.length && mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, value))).length) return [];
      for (const other of fns) if (!out.some((known) => same(known, other))) out.push(other);
    }
  }
  // `base.render()`: an override in a subclass may run instead, unless the receiver is followed to where it is made (`functionsRun`).
  // (On a parameter, every implementation its type admits: a caller out of sight may pass any.)
  const implemented = !classMethodCall(mod, call.expression) ? undefined
    : paramPathOf(mod, call.expression) ? memberImplementations(mod, call.expression) : functionsRun(mod, call.expression);
  if (implemented) {
    if (implemented.unknown || implemented.params.length) return [];
    for (const fn of implemented.fns) if (!out.some((known) => same(known, fn))) out.push(fn);
  }
  if (out.length) return out;
  // `layout().wrap(children)` with `wrap` an interface method: what the receiver is followed to holds (`functionsRun`).
  if (!implemented && calleeMember(mod, call.expression)?.name !== undefined && !paramPathOf(mod, call.expression)) {
    const found = functionsRun(mod, call.expression);
    if (!found.unknown && !found.params.length && found.fns.length) return found.fns;
  }
  // `(a ? f : g)()`, `make()()`, `(f ?? g)()`: the functions the value may be, every one (not the first its type was made from).
  const callee = skipOuter(mod, call.expression);
  if (call.kind === k.CallExpression && callee.kind !== k.Identifier && callee.kind !== k.PropertyAccessExpression && callee.kind !== k.ElementAccessExpression &&
      callee.kind !== k.SuperKeyword) {
    const found = callbacksIn(mod, callee);
    return found.unknown || found.params.length ? [] : found.fns;
  }
  // `const run = pass(f); run(p)`: a binding of the one function a call returns, which the checker names no code for.
  if (call.kind === k.CallExpression && callee.kind === k.Identifier && declarationOf(mod, callee)?.kind === k.VariableDeclaration) {
    const found = functionsCalled(mod, callee);
    if (!found.unknown && !found.params.length && found.fns.length) return found.fns.map((fn) => implementationOf(mod, fn) ?? fn);
  }
  // A property or parameter that holds a function: the signature knows which.
  const signature = signatureOf(mod, call);
  const declaration = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
  if (!declaration || isExternalPath(declaration.path)) return [];
  const fn = declaration.resolve() && implementationOf(mod, declaration.resolve()!);
  return fn ? [fn] : [];
}

/**
 * The values assigned in this module to a `let` or `var`, or to a property of an object
 * written in it (`g = f`, `o.g = f`, `g ??= f`), besides what it is declared with.
 * `unknown` when one is assigned in a way not followed here (`[g] = [f]`, `for (g of
 * fs)`). Undefined for anything else (a `const`, a parameter, a class member).
 */
export function reassigned(mod: ModuleAnalysis, declaration: Ast.Node): Ast.Node[] | 'unknown' | undefined {
  const k = mod.kind;
  let name: Ast.Node | undefined;
  if (declaration.kind === k.VariableDeclaration) {
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || isConstName(mod, variable.name)) return undefined;
    name = variable.name;
  } else if ((declaration.kind === k.PropertyAssignment || declaration.kind === k.ShorthandPropertyAssignment || declaration.kind === k.MethodDeclaration) &&
      declaration.parent?.kind === k.ObjectLiteralExpression) {
    name = (declaration as Ast.PropertyAssignment).name;
  }
  if (!name) return undefined;
  // An object of the project another module may change (`hooks.run = f` where it is imported, `Object.assign`, `import()`): not followed there.
  const holder = declaration.kind !== k.VariableDeclaration ? declaration.parent?.parent : undefined;
  const home = declaration.getSourceFile().fileName === mod.file;
  if (holder?.kind === k.VariableDeclaration && (holder as Ast.VariableDeclaration).name.kind === k.Identifier &&
      mod.host.listWriter(holder as Ast.VariableDeclaration, home)) return 'unknown';
  if (!home) return undefined;
  const key = keyOf(declaration);
  const known = mod.reassignments.get(key);
  if (known !== undefined) return known;
  let out: Ast.Node[] | 'unknown' = [];
  if (declaration.kind !== k.VariableDeclaration) {
    // `o.g = f`: an assignment of a property of that name the checker resolves to this one.
    const text = nameOfProperty(mod, name);
    const ours = (access: Ast.PropertyAccessExpression) => !!symbolAt(mod, access.name)?.declarations.some((handle) => same(handle.resolve() ?? access, declaration));
    for (const { access, value } of text === undefined ? [] : propertyAssignments(mod).get(text) ?? []) {
      if (!ours(access)) continue;
      if (!value) {
        out = 'unknown';
        break;
      }
      out.push(value);
    }
    mod.reassignments.set(key, out);
    return out;
  }
  const symbol = symbolAt(mod, name);
  for (const handle of symbol ? symbolReferences(mod, symbol) : []) {
    const reference = handle.resolve();
    if (!reference || same(reference, name)) continue;
    let target: Ast.Node = reference;
    if (target.parent?.kind === k.PropertyAccessExpression && same((target.parent as Ast.PropertyAccessExpression).name, target)) target = target.parent;
    while (target.parent && isWrapper(mod, target.parent)) target = target.parent;
    const parent = target.parent;
    if (parent && isAssignment(mod, parent) && same(parent.left, target)) {
      out.push(parent.right);
      continue;
    }
    // A target of a destructuring assignment or a loop: what it gets is not followed here.
    let up: Ast.Node | undefined = parent;
    while (up && (up.kind === k.ArrayLiteralExpression || up.kind === k.ObjectLiteralExpression || up.kind === k.PropertyAssignment ||
      up.kind === k.ShorthandPropertyAssignment || up.kind === k.SpreadElement || up.kind === k.SpreadAssignment)) {
      const next: Ast.Node | undefined = up.parent;
      if (next && isAssignment(mod, next) && same(next.left, up)) {
        out = 'unknown';
        break;
      }
      up = next;
    }
    if (out === 'unknown') break;
    if ((parent?.kind === k.ForOfStatement || parent?.kind === k.ForInStatement) && same((parent as Ast.ForOfStatement).initializer, target)) {
      out = 'unknown';
      break;
    }
  }
  mod.reassignments.set(key, out);
  return out;
}

/**
 * The assignments of a property by name in this module (`o.g = f`), with the value
 * assigned; none for one assigned by destructuring (`[o.g] = list`), which `reassigned`
 * does not follow.
 */
function propertyAssignments(mod: ModuleAnalysis): Map<string, { access: Ast.PropertyAccessExpression; value: Ast.Node | undefined }[]> {
  if (mod.propertyWrites) return mod.propertyWrites;
  const k = mod.kind;
  const out = new Map<string, { access: Ast.PropertyAccessExpression; value: Ast.Node | undefined }[]>();
  const add = (access: Ast.PropertyAccessExpression, value: Ast.Node | undefined) => {
    const list = out.get(access.name.text) ?? [];
    list.push({ access, value });
    out.set(access.name.text, list);
  };
  const targets = (node: Ast.Node): void => {
    const inner = skipOuter(mod, node);
    if (inner.kind === k.PropertyAccessExpression) add(inner as Ast.PropertyAccessExpression, undefined);
    else if (inner.kind === k.ArrayLiteralExpression || inner.kind === k.ObjectLiteralExpression || inner.kind === k.PropertyAssignment ||
      inner.kind === k.SpreadElement || inner.kind === k.SpreadAssignment || inner.kind === k.BinaryExpression) inner.forEachChild(targets);
  };
  const visit = (node: Ast.Node): void => {
    if (isAssignment(mod, node)) {
      const left = skipOuter(mod, node.left);
      if (left.kind === k.PropertyAccessExpression) add(left as Ast.PropertyAccessExpression, node.right);
      else if (left.kind === k.ArrayLiteralExpression || left.kind === k.ObjectLiteralExpression) targets(left);
    }
    node.forEachChild(visit);
  };
  mod.sourceFile.forEachChild(visit);
  return (mod.propertyWrites = out);
}

/**
 * The project functions an expression may evaluate to: a function written there, one
 * a binding or property holds, either branch of a conditional, what a project
 * function called there returns, a function a library wrapper is given.
 */
export function functionsOf(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): FnNode[] {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (isFunctionLiteral(mod, node) || (isFnNode(mod, node) && node.body)) return [node];
  if (depth > 4) return [];
  if (node.kind === k.ConditionalExpression) {
    const conditional = node as Ast.ConditionalExpression;
    return [...functionsOf(mod, conditional.whenTrue, depth + 1), ...functionsOf(mod, conditional.whenFalse, depth + 1)];
  }
  if (node.kind === k.BinaryExpression) {
    const binary = node as Ast.BinaryExpression;
    const operator = binary.operatorToken.kind;
    if (operator === k.QuestionQuestionToken || operator === k.BarBarToken) return [...functionsOf(mod, binary.left, depth + 1), ...functionsOf(mod, binary.right, depth + 1)];
    if (operator === k.AmpersandAmpersandToken) return functionsOf(mod, binary.right, depth + 1);
    return [];
  }
  if (node.kind === k.CallExpression) {
    // `visit(p, makeBump())`: what the function called returns.
    const bodies = calleeBodies(mod, node as Ast.CallExpression);
    if (!bodies.length) {
      const wrapped = functionFromExpression(mod, node);
      return wrapped ? [wrapped] : [];
    }
    return bodies.flatMap((body) => (returnedExpressions(mod, body) ?? []).flatMap((value) => functionsOf(mod, value, depth + 1)));
  }
  if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return [];
  const member = calleeMember(mod, node);
  if (member?.name !== undefined) {
    const held = propertyValues(mod, member.receiver, member.name);
    if (held.values.length) return held.values.flatMap((value) => functionsOf(mod, value, depth + 1));
  }
  if (node.kind === k.ElementAccessExpression) return [];
  const fn = functionFromExpression(mod, node);
  return fn ? [fn] : [];
}

/** Whether a value may be an array: a list type, or a union with one (`string[] | number[]`). */
export function mayBeList(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const type = mod.checker.getNonNullableType(typeAt(mod, node));
  if (!(type.flags & TypeFlags.Union)) return mod.facts.isList(type);
  return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => mod.facts.isList(member));
}

/**
 * Whether a write of a function may happen after the call returns: in an async
 * function, after its first `await` (or inside a loop around it); in a generator,
 * anywhere, since its body runs as it is iterated.
 */
export function afterSuspension(mod: ModuleAnalysis, fn: FnNode, at: Ast.Node | undefined): boolean {
  const k = mod.kind;
  if ((fn as Ast.FunctionDeclaration).asteriskToken) return true;
  const async = (fn as Ast.FunctionDeclaration).modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword);
  if (!async || !fn.body) return false;
  let first: Ast.Node | undefined;
  const find = (node: Ast.Node): void => {
    if (first || isFunctionBoundary(mod, node)) return;
    if (node.kind === k.AwaitExpression || (node.kind === k.ForOfStatement && (node as Ast.ForOfStatement).awaitModifier)) {
      first = node;
      return;
    }
    node.forEachChild(find);
  };
  fn.body.forEachChild(find);
  if (!first) return false;
  if (!at || at.pos >= first.pos) return true;
  const loops = [k.ForStatement, k.ForOfStatement, k.ForInStatement, k.WhileStatement, k.DoStatement];
  for (let node = at.parent; node && !same(node, fn); node = node.parent) if (loops.includes(node.kind) && within(first, node)) return true;
  return false;
}

/**
 * For TACTIQL1004 and TACTIQL1005: a field argument that is each item of a list in a loop (see `loopItemIn`), and what
 * to write instead: a call for each value, written out where the list's values are literals written out.
 */
export function loopAdvice(mod: ModuleAnalysis, expression: Ast.Node): { at: Ast.Node; message: string } | undefined {
  const k = mod.kind;
  const loop = loopItemIn(mod, expression);
  if (!loop) return undefined;
  // The field's call, with the item replaced by each value (`avatar({ size: 24 })`), where the argument is the item itself.
  let call: Ast.Node | undefined = expression.parent;
  while (call && call.kind !== k.CallExpression && !isFunctionBoundary(mod, call)) call = call.parent;
  const node = skipOuter(mod, expression);
  const whole = node.kind === k.Identifier && (node as Ast.Identifier).text === loop.item;
  let calls: string[] | undefined;
  if (whole && loop.values && call?.kind === k.CallExpression) {
    const callee = skipOuter(mod, (call as Ast.CallExpression).expression);
    const field = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : undefined;
    const start = (call as Ast.CallExpression).arguments.pos;
    const source = mod.sourceFile.text.slice(start, (call as Ast.CallExpression).arguments.end);
    const from = expression.getStart(mod.sourceFile) - start;
    const shorthand = expression.parent?.kind === k.ShorthandPropertyAssignment;
    calls = field === undefined ? undefined : loop.values.map((value) =>
      `${field}(${source.slice(0, from)}${shorthand ? `${loop.item}: ` : ''}${value}${source.slice(from + textOf(mod, expression).length)})`.replace(/\(\s+/, '('));
  }
  return {
    at: expression,
    message: `"${loop.item}" is each item of "${textOf(mod, loop.list)}" in turn, and a query asks for a field once for each argument value it ` +
      'knows when it starts, not once for each pass of a loop. ' +
      (calls ? `Write one call for each value: ${calls.join(' and ')}.`
        : 'Write one call for each value the loop takes, or render a child component for each value that starts a query of its own with the value as a prop.'),
  };
}

/**
 * A name in `expression` that is each item of a list in a loop: the first parameter of a function handed to a list's
 * method that calls it per item (`SIZES.map((size) => ...)`), or the variable a `for...of` loop declares. With the list,
 * and the values its items are where the list is a `const` of an array of literals written out (`[24, 48] as const`).
 */
function loopItemIn(mod: ModuleAnalysis, expression: Ast.Node): { item: string; list: Ast.Node; values?: string[] } | undefined {
  const k = mod.kind;
  for (const reference of referencesIn(mod, expression)) {
    let name: Ast.Node = reference;
    while (name.kind === k.PropertyAccessExpression || name.kind === k.ElementAccessExpression) name = (name as Ast.PropertyAccessExpression).expression;
    name = skipOuter(mod, name);
    if (name.kind !== k.Identifier) continue;
    const declaration = declarationOf(mod, name);
    let list: Ast.Node | undefined;
    if (declaration?.kind === k.Parameter && (declaration.parent as FnNode | undefined)?.parameters[0] === declaration) {
      const callback = declaration.parent!;
      const call = callback.parent;
      const callee = call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments[0] === callback ? skipOuter(mod, (call as Ast.CallExpression).expression) : undefined;
      if (callee?.kind === k.PropertyAccessExpression && LOOP_METHODS.has((callee as Ast.PropertyAccessExpression).name.text)) list = (callee as Ast.PropertyAccessExpression).expression;
    } else if (declaration?.kind === k.VariableDeclaration && declaration.parent?.parent?.kind === k.ForOfStatement) {
      list = (declaration.parent.parent as Ast.ForOfStatement).expression;
    }
    if (!list) continue;
    // (The literals a `const` list holds, as written: `const SIZES = [24, 48] as const`.)
    const held = skipOuter(mod, list);
    const variable = held.kind === k.Identifier ? declarationOf(mod, held) : undefined;
    const initializer = variable?.kind === k.VariableDeclaration && isConstName(mod, (variable as Ast.VariableDeclaration).name) && (variable as Ast.VariableDeclaration).initializer
      ? skipOuter(mod, (variable as Ast.VariableDeclaration).initializer!) : held;
    const elements = initializer.kind === k.ArrayLiteralExpression ? (initializer as Ast.ArrayLiteralExpression).elements : undefined;
    const literal = (element: Ast.Node) => element.kind === k.NumericLiteral || element.kind === k.StringLiteral || element.kind === k.TrueKeyword || element.kind === k.FalseKeyword;
    const values = elements?.length && elements.length <= 8 && elements.every(literal) ? elements.map((element) => textOf(mod, element)) : undefined;
    return { item: (name as Ast.Identifier).text, list, ...(values ? { values } : {}) };
  }
  return undefined;
}

/** The longest references (`p.opts.n`) in an expression, each once. */
export function referencesIn(mod: ModuleAnalysis, expression: Ast.Node): Ast.Node[] {
  const k = mod.kind;
  const out: Ast.Node[] = [];
  const visit = (node: Ast.Node) => {
    if (node.kind === k.Identifier) {
      const parent = node.parent;
      // The name in `a.name` is not a reference of its own.
      if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
      let chain: Ast.Node = node;
      for (;;) {
        const outer = chain.parent;
        if (!outer || !within(outer, expression)) break;
        const isBase = (outer.kind === k.PropertyAccessExpression || outer.kind === k.ElementAccessExpression) &&
          same((outer as Ast.PropertyAccessExpression).expression, chain);
        if (!isBase && !isWrapper(mod, outer)) break;
        chain = outer;
      }
      out.push(chain);
      return;
    }
    node.forEachChild(visit);
  };
  visit(expression);
  return out;
}

