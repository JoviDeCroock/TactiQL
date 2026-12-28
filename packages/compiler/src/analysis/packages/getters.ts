/**
 * Getter functions an app hands a package with its data (`getOptionLabel`, `getItemKey`): a default that reads a
 * field, a result typed loosely.
 */
import type { CalleeTarget, FnNode, GetterReader, ParamPath } from '../analysis-types.ts';
import { ELEMENT } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes, type Diagnostic } from '../../diagnostics/diagnostics.ts';
import { type Effects, type Unresolved } from '../generic-effects.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isExternalCall } from '../spreads/actions.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { listItem } from '../spreads/handed-functions.ts';
import { invokedBy } from '../places/called-classes.ts';
import { calleeMember, diagnosticAt, isCallLike, isFnNode, isFunctionBoundary, isFunctionLiteral, isWrapper, literalKey, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { argumentsAt } from '../callbacks/bound-callbacks.ts';
import { isConstName } from '../bindings/assignments.ts';
import { builtinCalled } from './sinks.ts';
import { boundOf } from '../places/called-writes.ts';
import { resultUnused } from '../places/defaults.ts';
import { functionsAlong, getterAliases, getterSources, ownParamPath, paramPathOf } from '../callbacks/parameter-paths.ts';
import { functionsCalled, functionsHeld, functionsPut } from '../callbacks/function-values.ts';
import { returnedTypes, type Made } from '../callbacks/function-origins.ts';
import { calleeTarget, hookName } from '../returns/settled-bindings.ts';
import { writtenValue } from '../resolution/lost-reads.ts';
import { declarationOf, typeAt } from '../checker-access.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { functionOf, implementationOf } from '../fragment-arguments.ts';
import { looseEffectsOf, looselyTyped } from './loose-places.ts';
import { looseUseOf } from './loose-uses.ts';
import { holdsUnknown } from '../resolution/loose-values.ts';
import { visitDataReturns } from '../returns/consumers.ts';
import { typeHolds } from '../returns/summaries.ts';

/** For a field read from a particular instance, site is the call that made it. */
type GetterParameter = ParamPath & { site?: number };
/** Where the function a call runs comes from. `unsaid`: only where the type of its result says nothing of the data; of
 * a type that names the fields, they are in the query. */
type GetterSource = (GetterParameter | { owner: FnNode } | { made: Made }) & { unsaid?: boolean };

/** A caller passing a getter can hide its query result behind unknown.
 * A test of its identity needs no fields, but reading through a cast does. */
export function checkLooseGetter(mod: ModuleAnalysis, call: Ast.CallExpression, type: Sync.Type): void {
  const { TypeFlags } = mod.host.backend.sync;
  if (call.arguments.length) {
    checkBuiltinGetters(mod, call, type);
    checkHookGetter(mod, call, type);
  }
  if (type.flags & TypeFlags.Object && isExternalCall(mod, call)) return;
  // A field with arguments (todo.comments(...)) is a call of a member
  // of a parameter too. Its result has its own schema type and readers.
  if (mod.facts.carried(type).length && mod.facts.direct(withoutNullish(mod, listItem(mod, type) ?? type)).length) return;
  // (What `slot.g()` runs is found as any call's is, and gets its consumer fragments; what `slot.g.call(slot)` runs is not.)
  const run = skipOuter(mod, call.expression);
  const callee = invokedBy(mod, call)?.fn ?? run;
  checkGetter(mod, call, type, callee, false);
  const ran = lastOf(mod, boundOf(mod, callee)?.fn ?? callee);
  if (ran !== run && saysNothing(mod, type)) for (const owner of functionsCalled(mod, ran).fns) checkGetterResult(mod, call, type, { owner, unsaid: true });
}

/** A built-in can call the getter and return its result in a list or a promise, or as the accumulator. */
function checkBuiltinGetters(mod: ModuleAnalysis, call: Ast.CallExpression, type: Sync.Type): void {
  // A function written here has its own calls, checked in their own right. (What it returns itself is lost where the type says
  // nothing of it: `show(ready.then(() => todos[0]))` with a parameter typed `Promise<unknown>`.)
  const waits = /^(then|catch|fromAsync)$/.test(calleeMember(mod, call.expression)?.name ?? '');
  const handed = returnedByBuiltin(mod, call).filter((arg) => !isFunctionLiteral(mod, skipOuter(mod, arg)) || (waits && saysNothing(mod, type)));
  if (handed.length && isBuiltin(mod, call)) for (const arg of handed) checkGetter(mod, call, type, arg, true);
}

/** The functions a call hands to a method named as a built-in that returns what they return (see `isBuiltin`). */
function returnedByBuiltin(mod: ModuleAnalysis, call: Ast.CallExpression): Ast.Node[] {
  const name = calleeMember(mod, call.expression)?.name;
  if (name !== 'map' && name !== 'flatMap' && name !== 'reduce' && name !== 'reduceRight' &&
      name !== 'from' && name !== 'fromAsync' && name !== 'then' && name !== 'catch') return [];
  const callbacks = argumentsAt(mod, call, name === 'from' || name === 'fromAsync' ? 1 : 0);
  return name === 'then' ? [...callbacks, ...argumentsAt(mod, call, 1)] : callbacks;
}

/** Whether a method named as a built-in is it. */
function isBuiltin(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  const name = calleeMember(mod, call.expression)?.name;
  return builtinCalled(mod, call)?.name === (name === 'from' || name === 'fromAsync' ? `Array.${name}` : name);
}

/** The argument a hook calls, whose result it returns: alone, or (`useState`, `useReducer`) as the first of a pair. */
const CALLED_BY_HOOK: ReadonlyMap<string, number> = new Map([['useMemo', 0], ['useState', 0], ['useReducer', 2], ['useSyncExternalStore', 1]]);

/** `useMemo(get, [get])`: the hook calls the getter, and gives back what it returned. */
function checkHookGetter(mod: ModuleAnalysis, call: Ast.CallExpression, type: Sync.Type): void {
  const index = CALLED_BY_HOOK.get(calleeTarget(mod, call.expression)?.text ?? '');
  if (index === undefined || !CALLED_BY_HOOK.has(hookName(mod, call.expression) ?? '') || !isExternalCall(mod, call)) return;
  for (const arg of argumentsAt(mod, call, index)) if (!isFunctionLiteral(mod, skipOuter(mod, arg))) checkGetter(mod, call, type, arg, true, true);
}

/** `all.map((get) => get())`: the parameter of a function written there is what the list holds. What that function returns
 * is read where a built-in gives it back, or not at all (`all.forEach((run) => run())`). */
function checkInlineCall(mod: ModuleAnalysis, call: Ast.CallExpression, type: Sync.Type, value: Ast.Node, fn: FnNode): void {
  const k = mod.kind;
  let given: Ast.Node = fn;
  while (isWrapper(mod, given.parent)) given = given.parent;
  const each = given.parent as Ast.CallExpression;
  // (Of a function called by its name, `runItem(all[0])`, what every caller passes: a returned result is read out of sight.)
  if (!isFunctionLiteral(mod, fn) || each.kind !== k.CallExpression) return checkKept(mod, call, type, value, true);
  let node: Ast.Node = call;
  // (Not a cast: what it says is read is said here.)
  while (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.NonNullExpression || node.parent.kind === k.AwaitExpression) node = node.parent;
  if (!same(node.parent, fn) && !(node.parent.kind === k.ReturnStatement && same(functionOf(mod, node), fn))) return checkKept(mod, call, type, value);
  if (!returnedByBuiltin(mod, each).some((arg) => same(arg, given)) || !isBuiltin(mod, each)) return;
  const outer = waitedFor(mod, each);
  if (!resultUnused(mod, outer.parent.kind === k.AwaitExpression ? outer.parent : outer)) checkKept(mod, outer, withoutNullish(mod, typeAt(mod, outer)), value);
}

/** The `Promise.all(...)` a list of promises is handed to, or the call that made the list. */
function waitedFor(mod: ModuleAnalysis, list: Ast.CallExpression): Ast.CallExpression {
  let node: Ast.Node = list;
  while (isWrapper(mod, node.parent)) node = node.parent;
  const call = node.parent as Ast.CallExpression;
  return call.kind === mod.kind.CallExpression && !same(call.expression, node) && /^Promise\.(all|allSettled|any|race)$/.test(builtinCalled(mod, call)?.name ?? '') ? call : list;
}

/** A function taken out of a list, a Map or a store: what is put in there, anywhere in the project. */
function checkKept(mod: ModuleAnalysis, call: Ast.CallExpression, type: Sync.Type, value: Ast.Node, passed = false): void {
  // (Asked for only where it can matter: the answer makes the module depend on every one of the project.)
  if (!saysNothing(mod, type) || isFunctionLiteral(mod, skipOuter(mod, value))) return;
  // (A parameter typed `() => any` is told of what it is passed where that is passed.)
  if (passed && (mod.checker.getAwaitedType(type) ?? type).flags & mod.host.backend.sync.TypeFlags.Any) return;
  // (Of what callers pass, not the functions it can only be by its type: nothing may call the function around with one.)
  checkMade(mod, call, type, value);
  if (takenOut(mod, value)) for (const owner of passed ? functionsPut(mod, value).fns : functionsHeld(mod, value)) checkGetterResult(mod, call, type, { owner, unsaid: true });
}

/** A function another one made of the data (`hold(constant(todo))`): its code says nothing of what it returns, its type where it was made does. */
export function checkMade(mod: ModuleAnalysis, call: Ast.CallExpression, type: Sync.Type, value: Ast.Node = lastOf(mod, call.expression)): void {
  if (resultUnused(mod, call) || !saysNothing(mod, type) || isFunctionLiteral(mod, skipOuter(mod, value))) return;
  for (const made of functionsPut(mod, value).made) checkGetterResult(mod, call, type, { made, unsaid: true });
}

/** Methods of a list or a Map that give back one of what it holds. */
const GIVE_ONE: ReadonlySet<string> = new Set(['get', 'at', 'pop', 'shift', 'find', 'findLast']);

/** Whether a function is one of those a container holds: by its place there, in a loop, as the parameter of a function handed
 * each, or as a member of an object that is one of those (`all.get(id)!.load`). Not a member of an object made in sight
 * (see `madeInSight`), of which `storedGetters` and `getterAliases` say what it holds. */
function takenOut(mod: ModuleAnalysis, value: Ast.Node, depth = 0): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, value);
  if (depth > 4) return false;
  if (node.kind === k.ElementAccessExpression) {
    const { expression, argumentExpression } = node as Ast.ElementAccessExpression;
    return !/^\D/.test(literalKey(mod, argumentExpression) ?? '') || !madeInSight(mod, expression);
  }
  if (node.kind === k.CallExpression) {
    const { expression, arguments: given } = node as Ast.CallExpression;
    return GIVE_ONE.has(calleeMember(mod, expression)?.name ?? '') || !!given[0] && hookName(mod, expression) === 'useCallback' && !isFunctionLiteral(mod, skipOuter(mod, given[0]));
  }
  if (node.kind === k.PropertyAccessExpression) return !madeInSight(mod, (node as Ast.PropertyAccessExpression).expression);
  if (node.kind === k.BinaryExpression) return takenOut(mod, (node as Ast.BinaryExpression).left, depth + 1) || takenOut(mod, (node as Ast.BinaryExpression).right, depth + 1);
  if (node.kind !== k.Identifier) return false;
  let declared = declarationOf(mod, node);
  let member = false;
  if (declared?.kind === k.Parameter) return true;
  while (declared?.kind === k.BindingElement) {
    if (declared.parent.kind === k.ArrayBindingPattern) return true;
    member = true;
    declared = declared.parent.parent;
    if (declared.kind === k.Parameter) return true;
  }
  if (declared?.kind !== k.VariableDeclaration) return false;
  if (declared.parent.parent?.kind === k.ForOfStatement) return true;
  const { initializer } = declared as Ast.VariableDeclaration;
  return !!initializer && (member ? !madeInSight(mod, initializer) : takenOut(mod, initializer, depth + 1));
}

/** Whether an object is the one a `const` of the project is made with (`new Box(get)`, a literal), or `this`: not another of its type. */
function madeInSight(mod: ModuleAnalysis, value: Ast.Node, depth = 0): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, value);
  if (node.kind === k.NewExpression || node.kind === k.ObjectLiteralExpression || node.kind === k.ThisKeyword) return true;
  if (node.kind === k.PropertyAccessExpression) return madeInSight(mod, (node as Ast.PropertyAccessExpression).expression, depth);
  if (node.kind !== k.Identifier || depth > 4) return false;
  const declared = declarationOf(mod, node);
  if (declared?.kind !== k.VariableDeclaration) return !!declared && declared.kind !== k.Parameter && declared.kind !== k.BindingElement;
  const { initializer, name } = declared as Ast.VariableDeclaration;
  return !!initializer && isConstName(mod, name) && madeInSight(mod, initializer, depth + 1);
}

/** Whether the type of a call's result says nothing of what it is, or of something in it. */
function saysNothing(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const result = withoutNullish(mod, mod.checker.getAwaitedType(type) ?? type);
  return !!(result.flags & mod.host.backend.sync.TypeFlags.Any) || looselyTyped(mod, result) || holdsUnknown(mod, result);
}

/** `(0, box.load)()`: what a comma gives. */
function lastOf(mod: ModuleAnalysis, value: Ast.Node): Ast.Node {
  const node = skipOuter(mod, value) as Ast.BinaryExpression;
  return node.kind === mod.kind.BinaryExpression && node.operatorToken.kind === mod.kind.CommaToken ? lastOf(mod, node.right) : value;
}

function checkGetter(mod: ModuleAnalysis, call: Ast.CallExpression, type: Sync.Type, callee: Ast.Node, implicit: boolean, unsaid = false): void {
  const value = lastOf(mod, boundOf(mod, callee)?.fn ?? callee);
  getterDefaults(mod, call, type, value);
  const direct = paramPathOf(mod, value) ?? restGetter(mod, value);
  if (direct) {
    checkGetterResult(mod, call, type, { ...direct, unsaid });
    checkInlineCall(mod, call, type, value, direct.fn);
    return;
  }
  // A direct call has consumer fragments. A built-in calling the same
  // function has no call site of its own to link to those fragments.
  if (implicit) for (const owner of functionsCalled(mod, value).fns) checkGetterResult(mod, call, type, { owner, unsaid });
  const target = calleeTarget(mod, value);
  for (const param of getterAliases(mod, value, target)) checkGetterResult(mod, call, type, { ...param, unsaid });
  for (const param of storedGetters(mod, target)) checkGetterResult(mod, call, type, { ...param, unsaid });
  checkKept(mod, call, type, value);
}

/** A default can supply the getter at the binding itself or on any object above it. */
function getterDefaults(mod: ModuleAnalysis, call: Ast.CallExpression, type: Sync.Type, value: Ast.Node): void {
  const k = mod.kind;
  const path: string[] = [];
  let node = skipOuter(mod, value);
  const seen = new Set<Ast.Node>();
  while (!seen.has(node)) {
    seen.add(node);
    const member = calleeMember(mod, node);
    if (member?.name !== undefined) {
      path.unshift(member.name);
      node = member.receiver;
      continue;
    }
    if (node.kind !== k.Identifier) return;
    const written = writtenValue(mod, node);
    if (written === node) break;
    node = skipOuter(mod, written);
  }
  const add = (arg: Ast.Node | undefined) => {
    if (!arg) return;
    const found = functionsAlong(mod, arg, path);
    for (const owner of found.fns) checkGetterResult(mod, call, type, { owner });
    for (const param of found.params) checkGetterResult(mod, call, type, param);
  };
  let at = declarationOf(mod, node);
  if (!at || at.getSourceFile().fileName !== mod.file) return;
  while (at?.kind === k.BindingElement) {
    const element = at as Ast.BindingElement;
    add(element.initializer);
    const key = element.parent.kind === k.ObjectBindingPattern
      ? nameOfProperty(mod, element.propertyName ?? element.name)
      : String((element.parent as Ast.ArrayBindingPattern).elements.findIndex((e) => same(e, element)));
    if (key === undefined) return;
    path.unshift(key);
    at = element.parent.parent;
  }
  if (path.length && at?.kind === k.Parameter) add((at as Ast.ParameterDeclaration).initializer);
}

/** A callback stored on an instance or the object a factory returns. */
function storedGetters(mod: ModuleAnalysis, target: CalleeTarget | undefined): GetterParameter[] {
  const k = mod.kind;
  const symbol = target?.symbol;
  const handle = symbol?.valueDeclaration ?? symbol?.declarations[0];
  if (!target || !handle || isExternalPath(handle.path)) return [];
  const property = handle.resolve();
  let receiver = target.receiver;
  const seen = new Set<number>();
  while (receiver?.kind === k.Identifier && !seen.has(receiver.pos)) {
    seen.add(receiver.pos);
    receiver = skipOuter(mod, writtenValue(mod, receiver));
  }
  const site = receiver && isCallLike(mod, receiver) && receiver.getSourceFile().fileName === mod.file ? receiver.pos : undefined;
  const held = property?.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name :
    property?.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : undefined;
  const declared = site !== undefined && held ? declarationOf(mod, skipOuter(mod, held)) : property;
  if (!declared?.parent) return [];
  if (declared.kind === k.Parameter && (declared.parent.kind === k.Constructor || site !== undefined)) {
    const fn = implementationOf(mod, declared.parent);
    const index = fn?.parameters.findIndex((p) => p.pos === declared.pos);
    return fn && index !== undefined && index >= 0 ? [{ fn, index, path: [], site }] : [];
  }
  if (!target.receiver || declared.kind !== k.PropertyDeclaration) return [];
  const fn = implementationOf(mod, declared.parent);
  if (!fn?.body) return [];
  const params: GetterParameter[] = [];
  const visit = (node: Ast.Node) => {
    if (node.kind === k.BinaryExpression) {
      const assignment = node as Ast.BinaryExpression;
      const key = calleeMember(mod, assignment.left);
      if (assignment.operatorToken.kind === k.EqualsToken && key?.receiver.kind === k.ThisKeyword && key.name === target.text) {
        const param = ownParamPath(mod, assignment.right, fn);
        if (param) params.push({ fn, ...param, site });
      }
    }
    if (!isFunctionBoundary(mod, node)) node.forEachChild(visit);
  };
  visit(fn.body);
  return params;
}

/** A promise handed to .then() need not be read. An empty handler
 * or a comparison with null asks for no field of the resolved value. */
function getterIgnored(mod: ModuleAnalysis, use: Unresolved): boolean {
  const next = use.at.parent;
  if (use.kind !== 'shape' || next?.kind !== mod.kind.CallExpression) return false;
  const then = next as Ast.CallExpression;
  if (then.expression !== use.at || calleeMember(mod, use.at)?.name !== 'then' || builtinCalled(mod, then)?.name !== 'then') return false;
  const handler = then.arguments[0];
  if (!handler) return false;
  const { fns, params, unknown } = functionsCalled(mod, handler);
  return !unknown && !params.length && !!fns.length && fns.every((fn) => {
    if (!fn.parameters.length) return fn.kind === mod.kind.ArrowFunction;
    const read = looseEffectsOf(mod, fn, 0, [], false, 0);
    return !!read && !read.reads.length && !read.transfers.length && !read.unresolved.length;
  });
}

function checkGetterResult(mod: ModuleAnalysis, call: Ast.CallExpression, type: Sync.Type, source: GetterSource): void {
  const param = 'fn' in source ? source : undefined;
  const around = functionOf(mod, call);
  // (Of a class that keeps what it is given, its constructor.)
  const fn = 'fn' in source ? source.fn : 'owner' in source ? source.owner : around as FnNode | undefined;
  if (!fn?.body) return;
  const { body } = fn;
  const { TypeFlags } = mod.host.backend.sync;
  const reader = around && isFnNode(mod, around) ? around : fn;
  // A built-in wraps the callback result (for example any[]). The
  // argument check already reports an explicit () => any at the handoff.
  const annotation = param && !param.path.length && fn.parameters[param.index]?.type;
  if (annotation && annotation.kind === mod.kind.FunctionType && (annotation as Ast.FunctionTypeNode).type?.kind === mod.kind.AnyKeyword) return;
  const holdsAny = (each: Sync.Type) => !!((mod.checker.getAwaitedType(each) ?? each).flags & TypeFlags.Any);
  if (param && holdsAny(type)) {
    // An explicitly untyped parameter or return is checked at the argument.
    const parameter = param.fn.parameters[param.index];
    if (!parameter || parameter.dotDotDotToken) return;
    let declared = typeAt(mod, parameter);
    for (const key of param.path) declared = mod.facts.propertyType(withoutNullish(mod, declared), key) ?? declared;
    if (declared.flags & TypeFlags.Any || mod.facts.callSignaturesOf(declared).some((s) => holdsAny(mod.checker.getReturnTypeOfSignature(s)))) return;
  }
  const effects = looseUseOf(mod, reader, call);
  const used = (e: Effects) => e.reads.length || e.transfers.length || e.unresolved.length;
  if (!used(effects)) return;
  if (!effects.reads.length && !effects.transfers.length && effects.unresolved.every((use) => getterIgnored(mod, use))) return;
  // An await is a new starting point. The caller can test the result
  // without reading it, or take it apart long after it made the promise.
  const awaited = !effects.reads.length && !effects.transfers.length &&
    effects.unresolved.every((use) => use.kind === 'shape' && use.at.parent?.kind === mod.kind.AwaitExpression)
    ? effects.unresolved.map((use) => use.at.parent!) : undefined;
  if (awaited) {
    const item = listItem(mod, mod.checker.getAwaitedType(type) ?? type);
    if (item && !looselyTyped(mod, item) && !holdsUnknown(mod, item) &&
        awaited.every((node) => !looseUseOf(mod, reader, node, [], true).reads.length)) return;
  }
  const loses = (owner: Ast.Node, at: readonly string[] = 'made' in source ? source.made.path : []) => {
    if (owner.getSourceFile().fileName === mod.file && mod.diagnostics.some((d) =>
      d.code === codes.typedAny && d.start <= owner.getStart(mod.sourceFile) && d.end >= owner.end)) return false;
    let read = false;
    visitLost(mod, owner, at, (path, items) => {
      if (read) return;
      // A generic helper ties its result to the concrete type each caller
      // supplies. Only a getter that hides the result itself loses that link.
      const result = type.flags & TypeFlags.TypeParameter
        ? mod.checker.getReturnTypeOfSignature(mod.facts.declaredSignature(owner as FnNode)) : type;
      const place = hiddenGetterPath(mod, result, path, !!(type.flags & TypeFlags.Any) || items && holdsUnknown(mod, result), !!source.unsaid);
      if (!place) return;
      const list = place.list || items;
      read = !awaited && !place.path.length && !list ||
        (awaited ?? [call]).some((node) => used(looseUseOf(mod, reader, node, place.path, list)));
    });
    return read;
  };
  // A read on the instance itself belongs to that call, even when another caller hands
  // the same constructor a getter whose result still holds query data.
  const file = fn.getSourceFile().fileName;
  const made = param?.site === undefined ? undefined : mod.getterReaders.find((r) =>
    r.site === param.site && r.file === file && r.start === body.pos);
  const getters: readonly Ast.Node[] = 'owner' in source ? [source.owner] : 'made' in source ? [source.made.value] :
    made ? getterSources(mod, made, source) : mod.host.bindersOf(fn, source.index, source.path, true).fns;
  const lost = getters.find((owner) => loses(owner));
  const start = call.getStart(mod.sourceFile);
  if (mod.diagnostics.some((d) => d.severity === 'error' && (
    d.start <= start && d.end >= call.end ||
    d.code === codes.typedAny && d.start >= start && d.end <= call.expression.end
  ))) return;
  const message = (owner: Ast.Node) =>
    `"${textOf(mod, call.expression)}" returns query data from the function at ${mod.host.position(owner)}. Its type hides the fields read here. ` +
    'Read the fields in the callback and return those, or pass the data itself as a typed parameter.';
  if (lost) reportAt(mod, 'error', codes.callbackReturn, call, message(lost), { recipe: 'return-from-parameters' });
  else if (param && !made && file === mod.file) mod.getterUses.push({
    body: body.pos, index: param.index, path: param.path,
    check: (owner) => loses(owner)
      ? diagnosticAt(mod, 'error', codes.callbackReturn, start, call.end, message(owner), { recipe: 'return-from-parameters' })
      : undefined,
  });
}

/** Where in what a function returns the schema data is (`items`: in what it iterates over): by its summary; of a generator, or a function another one made, by its type. */
function visitLost(mod: ModuleAnalysis, owner: Ast.Node, at: readonly string[], found: (path: readonly string[], items: boolean) => void): void {
  if (isFunctionBoundary(mod, owner) && !(owner as Ast.FunctionDeclaration).asteriskToken) return visitDataReturns(mod.host.summaryFor(owner as FnNode), [], (path) => found(path, false));
  const visit = (type: Sync.Type, path: readonly string[]): void => {
    if (mod.facts.carried(type).length) return found(path, !mod.facts.direct(type).length);
    if (path.length < 4) for (const property of typeHolds(mod, type) ? mod.checker.getPropertiesOfType(type) : []) visit(withoutNullish(mod, mod.checker.getTypeOfSymbol(property)), [...path, property.name]);
  };
  for (const returns of returnedTypes(mod, owner, at)) visit(returns, []);
}

export function getterProblems(mod: ModuleAnalysis, reader: GetterReader, caller: ModuleAnalysis): Diagnostic[] {
  const problems: Diagnostic[] = [];
  for (const use of mod.getterUses) {
    if (reader.start !== use.body) continue;
    for (const owner of caller.getterSources(reader, use)) {
      const problem = use.check(owner);
      if (problem) {
        problems.push(problem);
        break;
      }
    }
  }
  return problems;
}

/** A call of args[1] on a rest tuple receives the next positional argument. */
function restGetter(mod: ModuleAnalysis, value: Ast.Node): ParamPath | undefined {
  const node = skipOuter(mod, value);
  if (node.kind !== mod.kind.ElementAccessExpression) return;
  const access = node as Ast.ElementAccessExpression;
  const base = skipOuter(mod, access.expression);
  if (base.kind !== mod.kind.Identifier) return;
  const parameter = declarationOf(mod, base);
  if (parameter?.kind !== mod.kind.Parameter || !(parameter as Ast.ParameterDeclaration).dotDotDotToken) return;
  const fn = parameter.parent;
  if (!isFnNode(mod, fn) || fn.getSourceFile().fileName !== mod.file) return;
  const index = literalKey(mod, access.argumentExpression);
  if (index && /^(0|[1-9]\d*)$/.test(index)) return { fn, index: fn.parameters.length - 1 + Number(index), path: [] };
  return undefined;
}

/** A query summary names members but does not include list indices. The
 * type at the call says where an index can appear and what it exposes. */
function hiddenGetterPath(mod: ModuleAnalysis, result: Sync.Type, path: readonly string[], cast: boolean, unsaid: boolean): { path: string[]; list: boolean } | undefined {
  const { TypeFlags, IndexKind } = mod.host.backend.sync;
  let type = withoutNullish(mod, mod.checker.getAwaitedType(result) ?? result);
  // (`JSON.stringify(use(ready.then(get)))`: a promise of any, by the place it is written at. A member typed any is told of
  // what it is given where the getter is handed over.)
  const promised = !!(type.flags & TypeFlags.Any);
  const keys: string[] = [];
  const throughList = () => {
    if (!mod.facts.isList(type)) return false;
    type = withoutNullish(mod, mod.checker.getIndexTypeOfType(type, IndexKind.Number) ?? type);
    return true;
  };
  for (const name of path) {
    if (throughList()) keys.push(ELEMENT);
    keys.push(name);
    if (looselyTyped(mod, type) || type.flags & TypeFlags.Any) continue;
    const member = mod.facts.propertyType(type, name);
    if (!member) return undefined;
    type = withoutNullish(mod, member);
  }
  const list = throughList();
  if (cast || promised || looselyTyped(mod, type) ||
      !unsaid && type.flags & TypeFlags.Object && !mod.facts.direct(type).length && !typeHolds(mod, type)) return { path: keys, list };
  return undefined;
}

