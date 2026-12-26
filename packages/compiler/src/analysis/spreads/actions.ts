/**
 * Actions (`useAction`) and the function an expression names, through imports, aliases, wrappers and members
 * (`calleeFunction`).
 */
import type { CallLike, FnNode } from '../analysis-types.ts';
import type { Ast } from '../../checker/backend.ts';
import { isExternalPath, isPackagePath } from '../builtins.ts';
import { USE_ACTION } from '../../schema/codegen.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { tactiqlPackageOf } from '../../shared/own-packages.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isCallLike, isFnNode, isFunctionLiteral, skipOuter, textOf } from '../syntax-helpers.ts';
import { calleeBodies, hooksCalled, implementationOf, valueBodies } from '../fragment-arguments.ts';
import { prepare } from '../module/drive.ts';
import { ownerName } from '../owners/entries.ts';
import { valueBranches } from '../returns/summaries.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { declarationOf, signatureOf, symbolAt, typeAt } from '../checker-access.ts';
import { isConstName } from '../bindings/assignments.ts';
import { generatedEntry } from '../operations/executor-calls.ts';
import { lazyComponent } from '../callbacks/loaded-components.ts';
import { memoInputs, typeOnlyCallee } from '../callbacks/function-values.ts';
import { makesFunction, passesThrough } from '../callbacks/returned-functions.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { returnedExpressions } from './returned-items.ts';

// ---------------------------------------------------------------------------
// Fragment spreads: passing data into another function
// ---------------------------------------------------------------------------

export function functionFromDeclaration(mod: ModuleAnalysis, node: Ast.Node | undefined, depth = 0): FnNode | undefined {
  if (!node || depth > 4) return undefined;
  const k = mod.kind;
  // An overload signature runs its implementation.
  if (isFnNode(mod, node)) return node.body ? node : implementationOf(mod, node);
  if (node.kind === k.VariableDeclaration) {
    const initializer = (node as Ast.VariableDeclaration).initializer;
    return initializer ? functionFromExpression(mod, initializer, depth + 1) : undefined;
  }
  // `export default memo(Details)`.
  if (node.kind === k.ExportAssignment) return functionFromExpression(mod, (node as Ast.ExportAssignment).expression, depth + 1);
  // `const [run, pending] = useAction(fn)`: calling `run` runs `fn`, and resolves to what it returns.
  if (node.kind === k.BindingElement && node.parent?.kind === k.ArrayBindingPattern && (node.parent as Ast.ArrayBindingPattern).elements[0] === node) {
    const declaration = node.parent.parent;
    const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    const call = initializer && skipOuter(mod, initializer);
    if (call?.kind === k.CallExpression && isUseAction(mod, call as Ast.CallExpression)) {
      const action = (call as Ast.CallExpression).arguments[0];
      const fn = action && unbound(mod, skipOuter(mod, action));
      return fn ? functionFromExpression(mod, fn, depth + 1) : undefined;
    }
  }
  return undefined;
}

/**
 * The name of a function given to `useAction(fn)`: the action is called through `run`,
 * so its parameters get fragments as a named function's do, from what the calls of
 * `run` pass. It goes by the function it is written in and by `run`'s name
 * (`<Component>_<run>`, `<Component>_action` when the tuple is kept whole), with an
 * ordinal when another action of this module goes by the same, so the locals of
 * different functions never collide. Only syntax goes into it.
 */
export function actionName(mod: ModuleAnalysis, fn: FnNode): string | undefined {
  if (!actionCall(mod, fn)) return undefined;
  if (!mod.actionNames) {
    mod.actionNames = new Map();
    const counts = new Map<string, number>();
    prepare(mod);
    for (const other of [...mod.functions].sort((a, b) => a.pos - b.pos)) {
      const call = actionCall(mod, other);
      if (!call) continue;
      const base = `${ownerName(mod, other) ?? mod.moduleName}_${actionRunName(mod, call) ?? 'action'}`;
      const ordinal = (counts.get(base) ?? 0) + 1;
      counts.set(base, ordinal);
      mod.actionNames.set(keyOf(other), ordinal > 1 ? `${base}_${ordinal}` : base);
    }
  }
  return mod.actionNames.get(keyOf(fn));
}

/** The `useAction(fn)` call a function literal is given to. */
export function actionCall(mod: ModuleAnalysis, fn: FnNode): Ast.CallExpression | undefined {
  const k = mod.kind;
  if (!isFunctionLiteral(mod, fn)) return undefined;
  let node: Ast.Node = fn;
  while (node.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.AsExpression || node.parent.kind === k.SatisfiesExpression)) node = node.parent;
  const call = node.parent;
  if (!call || call.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], node)) return undefined;
  return isUseAction(mod, call as Ast.CallExpression) ? call as Ast.CallExpression : undefined;
}

/** `run` in `const [run] = useAction(fn)`. */
function actionRunName(mod: ModuleAnalysis, call: Ast.CallExpression): string | undefined {
  const k = mod.kind;
  let held: Ast.Node = call;
  while (held.parent && (held.parent.kind === k.ParenthesizedExpression || held.parent.kind === k.AsExpression || held.parent.kind === k.SatisfiesExpression)) held = held.parent;
  const declaration = held.parent;
  if (declaration?.kind !== k.VariableDeclaration || (declaration as Ast.VariableDeclaration).name.kind !== k.ArrayBindingPattern) return undefined;
  const run = ((declaration as Ast.VariableDeclaration).name as Ast.ArrayBindingPattern).elements[0];
  const name = run?.kind === k.BindingElement ? (run as Ast.BindingElement).name : undefined;
  return name?.kind === k.Identifier ? (name as Ast.Identifier).text : undefined;
}

/**
 * The function given to `useAction(fn)` when `expression` is its `run`, however it got
 * here: destructured where `useAction` is called (`const [run] = useAction(fn)`), the
 * tuple kept whole and indexed (`action[0]`) or destructured later (`const [run] =
 * action`), or returned from a hook of the project (`return run`, `return { run, pending }`,
 * `return [run, pending] as const`, `return useAction(fn)`) and taken from its call there.
 * `path` is where in `expression`'s value `run` is (`[0]` for the tuple itself). Only
 * `const` declarations are followed, and a hook only when every `return` hands back
 * the same action.
 */
function actionOf(mod: ModuleAnalysis, expression: Ast.Node, path: readonly (string | number)[] = [], depth = 0): FnNode | undefined {
  const found = actionsOf(mod, expression, path, depth);
  return found?.length === 1 ? found[0] : undefined;
}

/**
 * The functions given to `useAction(fn)` that `expression` may run (see `actionOf`):
 * also one of several, as a conditional, `??` or `||` holds them, or a hook returns
 * them (`return flag ? remove : archive`, an early `return` of another), with what a
 * hook returns of its parameters taken from what its call passes (`own ?? fallback`
 * with `own` not passed is `fallback`). Undefined when any of them cannot be followed;
 * empty when none runs (`undefined`).
 */
export function actionsOf(mod: ModuleAnalysis, expression: Ast.Node, path: readonly (string | number)[] = [], depth = 0, calls: readonly Ast.CallExpression[] = []): FnNode[] | undefined {
  if (depth > 8) return undefined;
  const memo = `${keyOf(expression)}:${path.join('.')}:${calls.map(keyOf).join(',')}`;
  if (mod.actions.has(memo)) return mod.actions.get(memo) ?? undefined;
  mod.actions.set(memo, null);
  const found = actionsOfUncached(mod, expression, path, depth, calls);
  mod.actions.set(memo, found ?? null);
  return found;
}

function actionsOfUncached(mod: ModuleAnalysis, expression: Ast.Node, path: readonly (string | number)[], depth: number, calls: readonly Ast.CallExpression[]): FnNode[] | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  const all = (nodes: readonly Ast.Node[], at: readonly (string | number)[], into: readonly Ast.CallExpression[] = calls): FnNode[] | undefined => {
    const out: FnNode[] = [];
    for (const item of nodes) {
      const found = actionsOf(mod, item, at, depth + 1, into);
      if (!found) return undefined;
      for (const fn of found) if (!out.some((other) => same(other, fn))) out.push(fn);
    }
    return out;
  };
  // `undefined`, `null`: no function runs.
  if ((node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined') || node.kind === k.NullKeyword) return [];
  // `flag ? remove : archive`, `own ?? fallback`.
  const branches = valueBranches(mod, node);
  if (branches && node.kind !== k.CallExpression) return all(branches, path);
  if (node.kind === k.CallExpression) {
    const call = node as Ast.CallExpression;
    if (isUseAction(mod, call)) {
      if (path.length !== 1 || path[0] !== 0 || !call.arguments[0]) return undefined;
      const action = unbound(mod, skipOuter(mod, call.arguments[0]));
      if (!action) return undefined;
      if (isFunctionLiteral(mod, action)) return [action];
      const fn = action.kind === k.Identifier || action.kind === k.PropertyAccessExpression ? functionFromExpression(mod, action) : undefined;
      return fn ? [fn] : undefined;
    }
    // `remove.bind(null)`: the same function, run with another `this` (which `run` does not read). With
    // arguments bound too, what a call passes lands on other parameters: not followed.
    const bound = calleeMember(mod, call.expression);
    if (bound?.name === 'bind' && call.arguments.length <= 1 && !path.length) return actionsOf(mod, bound.receiver, path, depth + 1, calls);
    if (isExternalCall(mod, call)) return undefined;
    // A hook of the project: what each of its `return`s hands back, its parameters being what this call passes. Of every
    // hook the callee may be (`const useIt = flag ? useAdd : useAddDone`), not the one its type was made from.
    // (Not `calleeBodies`, whose following of a member call through what its receiver holds asks every module: a hook's
    // module would depend on all of them, see `foreignHeld`.)
    const hooks = hooksCalled(mod, call);
    if (!hooks.length || calls.length > 4) return undefined;
    const returns = hooks.flatMap((hook) => returnsOf(mod, hook));
    return returns.length && hooks.every((hook) => returnsOf(mod, hook).length) ? all(returns, path, [...calls, call]) : undefined;
  }
  if (node.kind === k.ArrayLiteralExpression) {
    const index = path[0];
    const element = typeof index === 'number' ? (node as Ast.ArrayLiteralExpression).elements[index] : undefined;
    return element && element.kind !== k.SpreadElement ? actionsOf(mod, element, path.slice(1), depth + 1, calls) : undefined;
  }
  if (node.kind === k.ObjectLiteralExpression) {
    const name = path[0];
    if (typeof name !== 'string') return undefined;
    for (const property of (node as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.ShorthandPropertyAssignment && nameOfProperty(mod, (property as Ast.ShorthandPropertyAssignment).name) === name) {
        return actionsOf(mod, (property as Ast.ShorthandPropertyAssignment).name, path.slice(1), depth + 1, calls);
      }
      if (property.kind === k.PropertyAssignment && nameOfProperty(mod, (property as Ast.PropertyAssignment).name) === name) {
        return actionsOf(mod, (property as Ast.PropertyAssignment).initializer, path.slice(1), depth + 1, calls);
      }
    }
    return undefined;
  }
  if (node.kind === k.ElementAccessExpression) {
    const access = node as Ast.ElementAccessExpression;
    const key = skipOuter(mod, access.argumentExpression);
    const segment = key.kind === k.NumericLiteral ? Number((key as Ast.NumericLiteral).text)
      : key.kind === k.StringLiteral || key.kind === k.NoSubstitutionTemplateLiteral ? (key as Ast.StringLiteral).text : undefined;
    return segment === undefined ? undefined : actionsOf(mod, access.expression, [segment, ...path], depth + 1, calls);
  }
  if (node.kind === k.PropertyAccessExpression) {
    const access = node as Ast.PropertyAccessExpression;
    const name = nameOfProperty(mod, access.name);
    return name === undefined ? undefined : actionsOf(mod, access.expression, [name, ...path], depth + 1, calls);
  }
  if (node.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  if (!declaration) return undefined;
  // A parameter of a hook this is followed into from a call: what the call passes (nothing: no function).
  if (declaration.kind === k.Parameter && !path.length) {
    const owner = declaration.parent;
    const call = [...calls].reverse().find((candidate) => calleeBodies(mod, candidate).some((fn) => same(fn, owner)));
    if (!call || (declaration as Ast.ParameterDeclaration).dotDotDotToken || (declaration as Ast.ParameterDeclaration).name.kind !== k.Identifier) return undefined;
    const index = (owner as FnNode).parameters.indexOf(declaration as Ast.ParameterDeclaration);
    const arg = call.arguments[index];
    if (!arg) return (declaration as Ast.ParameterDeclaration).initializer ? actionsOf(mod, (declaration as Ast.ParameterDeclaration).initializer!, path, depth + 1, calls) : [];
    if (arg.kind === k.SpreadElement) return undefined;
    return actionsOf(mod, arg, path, depth + 1, calls.slice(0, calls.indexOf(call)));
  }
  if (declaration.kind === k.VariableDeclaration) {
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !variable.initializer || !isConstName(mod, variable.name)) return undefined;
    return actionsOf(mod, variable.initializer, path, depth + 1, calls);
  }
  if (declaration.kind !== k.BindingElement) return undefined;
  // A name a pattern destructures: the path from the declaration's value down to it.
  const steps: (string | number)[] = [];
  let element: Ast.Node = declaration;
  while (element.kind === k.BindingElement) {
    const binding = element as Ast.BindingElement;
    const pattern = binding.parent;
    if (binding.dotDotDotToken || !pattern) return undefined;
    if (pattern.kind === k.ArrayBindingPattern) steps.unshift((pattern as Ast.ArrayBindingPattern).elements.indexOf(binding));
    else {
      const name = nameOfProperty(mod, binding.propertyName ?? binding.name);
      if (name === undefined) return undefined;
      steps.unshift(name);
    }
    element = pattern.parent!;
  }
  if (element.kind !== k.VariableDeclaration) return undefined;
  const variable = element as Ast.VariableDeclaration;
  if (!variable.initializer || !isConstName(mod, variable.name)) return undefined;
  return actionsOf(mod, variable.initializer, [...steps, ...path], depth + 1, calls);
}

/** Whether a function type is the type of `run` in what the runtime's `useAction` returns. */
/**
 * What `useAction()` is given, with a binding that keeps the function as it is taken off:
 * `remove.bind(null)` is `remove`, and `actions.run.bind(actions)` is the method `run` of
 * `actions`, run with `this` being `actions`. Undefined when the binding changes what the
 * function is called with: arguments bound too (`run.bind(actions, 'urgent')` moves what a call
 * passes to later parameters) or a method bound to another object (`actions.run.bind(other)`).
 */
function unbound(mod: ModuleAnalysis, action: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  if (action.kind !== k.CallExpression) return action;
  const call = action as Ast.CallExpression;
  const bound = calleeMember(mod, call.expression);
  if (bound?.name !== 'bind') return action;
  // Function.prototype.bind, not a `bind` of the project's.
  const declaration = signatureOf(mod, call).declaration;
  if (!declaration || !isExternalPath(declaration.path)) return action;
  if (call.arguments.length > 1) return undefined;
  const fn = bound.receiver;
  const method = calleeMember(mod, fn);
  if (method && method.receiver.kind !== k.Identifier && method.receiver.kind !== k.ThisKeyword) return undefined;
  const member = method && declarationOf(mod, method.nameNode);
  if (method && member && isFnNode(mod, member) && member.kind !== k.FunctionDeclaration && member.kind !== k.ArrowFunction && member.kind !== k.FunctionExpression) {
    const self = call.arguments[0] && skipOuter(mod, call.arguments[0]);
    if (!self || textOf(mod, self) !== textOf(mod, method.receiver)) return undefined;
  }
  return fn;
}

export function isActionRun(mod: ModuleAnalysis, declaration: Ast.Node | undefined): boolean {
  const k = mod.kind;
  let node = declaration?.parent;
  for (let depth = 0; node && depth < 8; depth++, node = node.parent) {
    if (node.kind === k.FunctionDeclaration || node.kind === k.MethodSignature || node.kind === k.MethodDeclaration ||
        node.kind === k.PropertySignature || node.kind === k.VariableDeclaration) {
      const name = (node as Ast.FunctionDeclaration).name;
      return !!name && nameOfProperty(mod, name) === USE_ACTION;
    }
  }
  return false;
}

/**
 * A call of the runtime's `useAction`, imported from the generated module or from the
 * runtime itself. It is recognised by its symbol: what `run` resolves to is what the
 * function given returns, so reads of it select fields like reads of that value.
 */
export function isUseAction(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  if (generatedEntry(mod, call) === USE_ACTION) return true;
  const callee = skipOuter(mod, call.expression);
  if (callee.kind !== mod.kind.Identifier) return false;
  let symbol = symbolAt(mod, callee);
  if (!symbol) return false;
  if (symbol.flags & mod.host.backend.sync.SymbolFlags.Alias) symbol = mod.facts.aliased(symbol);
  return symbol.name === USE_ACTION && symbol.declarations.some((declaration) => tactiqlPackageOf(declaration.path) === '@tactiql/runtime');
}

/**
 * Follows a function value to its implementation, through wrappers like `memo(fn)`.
 * Only wrappers declared outside the project are seen through: they cannot know the
 * schema, so all they can do is pass props on. A wrapper written in the project may
 * rename or inject props, so the function it returns is what gets called.
 */
export function functionFromExpression(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): FnNode | undefined {
  if (depth > 4) return undefined;
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (isFunctionLiteral(mod, node)) return node;
  // The `run` of a `useAction(fn)`, kept or handed back by a hook: it runs `fn`.
  if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
    const action = actionOf(mod, node);
    if (action) return action;
  }
  if (node.kind === k.CallExpression) {
    // A higher-order component of the project that renders what it wraps with its props.
    const wrapped = transparentlyWrapped(mod, node as Ast.CallExpression);
    if (wrapped) return functionFromExpression(mod, wrapped, depth + 1);
    if (!isExternalCall(mod, node as Ast.CallExpression)) return undefined;
    // `lazy(() => import('./Details'))`: the component the loader loads.
    const lazy = lazyComponent(mod, node as Ast.CallExpression);
    if (lazy) return lazy === 'unread' ? undefined : lazy.fn;
    const owner = node.getSourceFile().fileName;
    if (owner !== mod.file && memoInputs(mod, node as Ast.CallExpression)) {
      let sites = mod.importedMemos.get(owner);
      if (!sites) mod.importedMemos.set(owner, (sites = new Set()));
      sites.add(node.pos);
    }
    for (const arg of (node as Ast.CallExpression).arguments) {
      // `useMemo(() => pick(kind))`: its value is what the function returns, not the function;
      // `lazy(() => import('./Item'))`: not the loader.
      if (makesFunction(mod, arg) || (mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, arg))).length && !passesThrough(mod, arg, node as Ast.CallExpression))) return undefined;
      const fn = functionFromExpression(mod, arg, depth + 1);
      if (fn) return fn;
    }
    return undefined;
  }
  if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
    const nameNode = node.kind === k.Identifier ? node : (node as Ast.PropertyAccessExpression).name;
    return functionFromDeclaration(mod, declarationOf(mod, nameNode), depth + 1);
  }
  return undefined;
}

/**
 * The component a higher-order component of the project wraps, when the call is one
 * that renders it with the same props: `withLogging(Item)` where `withLogging(Inner)`
 * returns a function `(props) => ... <Inner {...props} /> ...` that uses `props` for
 * nothing else. It then stands for the component itself, fragments included.
 */
export function transparentlyWrapped(mod: ModuleAnalysis, call: Ast.CallExpression): Ast.Node | undefined {
  const k = mod.kind;
  // A callee that may be several functions is no wrapper the checker's one names (`make()` of `const { make } = a ?? b`).
  const callee = skipOuter(mod, call.expression);
  if (callee.kind === k.Identifier ? valueBodies(mod, callee) !== undefined : typeOnlyCallee(mod, call)) return undefined;
  const declaration = signatureOf(mod, call).declaration;
  if (!declaration || isExternalPath(declaration.path)) return undefined;
  const outer = declaration.resolve() as FnNode | undefined;
  if (!outer || !isFnNode(mod, outer)) return undefined;
  const returned = returnedExpressions(mod, outer);
  if (!returned || returned.length !== 1) return undefined;
  const inner = skipOuter(mod, returned[0]!);
  if (!isFunctionLiteral(mod, inner)) return undefined;
  const props = (inner as FnNode).parameters[0]?.name;
  if (!props || props.kind !== k.Identifier || (inner as FnNode).parameters.length > 2) return undefined;
  const name = (props as Ast.Identifier).text;
  let uses = 0;
  let rendered: number | undefined;
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.Identifier && (node as Ast.Identifier).text === name && !same(node, props)) uses++;
    if (node.kind === k.JsxSelfClosingElement || node.kind === k.JsxOpeningElement) {
      const element = node as Ast.JsxSelfClosingElement;
      const [attribute, ...rest] = element.attributes.properties;
      const spread = attribute?.kind === k.JsxSpreadAttribute ? skipOuter(mod, (attribute as Ast.JsxSpreadAttribute).expression) : undefined;
      if (!rest.length && spread?.kind === k.Identifier && (spread as Ast.Identifier).text === name && element.tagName.kind === k.Identifier) {
        const tag = declarationOf(mod, element.tagName);
        const index = outer.parameters.findIndex((parameter) => same(parameter, tag));
        if (index >= 0) rendered = index;
      }
    }
    node.forEachChild(visit);
  };
  if ((inner as FnNode).body) visit((inner as FnNode).body!);
  return uses === 1 && rendered !== undefined ? call.arguments[rendered] : undefined;
}

/**
 * `Titled` held in `const Titled = withTitle(Item)`, where `Item` gets fragments: a
 * higher-order component the compiler does not see through, for messages.
 */
export function wrapperOf(mod: ModuleAnalysis, expression: Ast.Node): { call: string; wrapped: string } | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  const held = node.kind === k.Identifier ? declarationOf(mod, node) : undefined;
  if (held?.kind !== k.VariableDeclaration) return undefined;
  const initializer = (held as Ast.VariableDeclaration).initializer && skipOuter(mod, (held as Ast.VariableDeclaration).initializer!);
  if (initializer?.kind !== k.CallExpression) return undefined;
  for (const arg of (initializer as Ast.CallExpression).arguments) {
    const fn = functionFromExpression(mod, arg);
    if (fn && mod.host.entryFor(fn)) return { call: textOf(mod, initializer).split('\n')[0]!, wrapped: textOf(mod, arg) };
  }
  return undefined;
}

/** A call of a function declared outside the project's own code (a library, a `.d.ts`). */
export function isExternalCall(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  const declaration = signatureOf(mod, call).declaration;
  return !declaration || isExternalPath(declaration.path);
}

export function calleeFunction(mod: ModuleAnalysis, node: CallLike): FnNode | undefined {
  const k = mod.kind;
  // `const Logged = withLogging(Item)`: rendering it renders `Item`.
  const named = skipOuter(mod, isCallLike(mod, node) ? node.expression : node.tagName);
  const held = named.kind === k.Identifier ? declarationOf(mod, named) : undefined;
  if (held?.kind === k.VariableDeclaration && isConstName(mod, (held as Ast.VariableDeclaration).name)) {
    const initializer = (held as Ast.VariableDeclaration).initializer;
    const wrapped = initializer && skipOuter(mod, initializer).kind === k.CallExpression
      ? transparentlyWrapped(mod, skipOuter(mod, initializer) as Ast.CallExpression)
      : undefined;
    if (wrapped) return functionFromExpression(mod, wrapped);
  }
  const declaration = signatureOf(mod, node).declaration;
  if (
    declaration &&
    !isPackagePath(declaration.path) &&
    (declaration.kind === k.FunctionDeclaration ||
      declaration.kind === k.FunctionExpression ||
      declaration.kind === k.ArrowFunction ||
      declaration.kind === k.MethodDeclaration)
  ) {
    const fn = declaration.resolve() as FnNode | undefined;
    // An overload signature runs its implementation.
    const body = fn && implementationOf(mod, fn);
    if (body) return body;
  }
  // Wrapped components (`memo`, `forwardRef`, ...) resolve to the wrapper's signature.
  const callee = isCallLike(mod, node) ? node.expression : node.tagName;
  return functionFromExpression(mod, callee);
}

