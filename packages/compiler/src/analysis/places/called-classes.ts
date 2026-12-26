/**
 * The functions and classes a call may run, and a summary of what each writes (see field-writes.ts).
 */
import type { FieldSite, FnNode } from '../analysis-types.ts';
import { NO_ROOTS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import type { PropertyNames } from '../../checker/facts.ts';
import { ANY_NAMES, mergeWrite, unionNames, type FieldWrite, type FieldWrites } from '../field-writes.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { functionsCalled } from '../callbacks/function-values.ts';
import { afterSuspension, calleeBodies, functionOf, functionsOf, implementationOf } from '../fragment-arguments.ts';
import { calleeMember, isFnNode, isFunctionBoundary, isWrapper, skipOuter } from '../syntax-helpers.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { typeAt } from '../checker-access.ts';
import { ownParamPath } from '../callbacks/parameter-paths.ts';
import { calleeTarget } from '../returns/settled-bindings.ts';
import { propertyValues } from '../spreads/held-values.ts';
import { isAssignment, isConstName } from '../bindings/assignments.ts';
import { returnedExpressions } from '../spreads/returned-items.ts';
import { functionName, nameOfProperty } from '../module-syntax.ts';
import { callsNowIn, chainOf, differs, runsIn, writeTarget } from './aliases.ts';
import { fieldSitesIn } from './field-sites.ts';
import { codeLine } from './storage.ts';

/**
 * The functions a value may be (see `functionsCalled`), and whether it may be one the
 * compiler cannot follow: one it does not find, one a parameter of another function
 * than `container` holds (those of `container` are followed at its callers).
 */
export function writersOf(mod: ModuleAnalysis, value: Ast.Node, container: Ast.Node | undefined): { fns: FnNode[]; unknown: boolean } {
  const found = functionsCalled(mod, value);
  const fns: FnNode[] = [];
  for (const fn of [...found.fns, ...functionsOf(mod, value)]) {
    const body = implementationOf(mod, fn) ?? fn;
    if (!fns.some((other) => same(other, body))) fns.push(body);
  }
  const own = !!container && found.params.every((param) => same(param.fn, container));
  if (found.unknown || (found.params.length && !own)) return { fns, unknown: true };
  if (fns.length || found.params.length) return { fns, unknown: false };
  // Nothing found: a function of a library's (or the language's) is its own; any other, unknown.
  const node = skipOuter(mod, value);
  if (!mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, node))).length) return { fns, unknown: false };
  if (container && isFnNode(mod, container) && ownParamPath(mod, node, container as FnNode)) return { fns, unknown: false };
  return { fns, unknown: !libraryFunction(mod, node) };
}

/** Whether a value names a function a library or the language declares (in a `.d.ts`), not a value such a declaration holds. */
function libraryFunction(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const handles = calleeTarget(mod, skipOuter(mod, node))?.symbol?.declarations ?? [];
  if (handles.some((handle) => handle.path === mod.host.generatedPath)) return true;
  return handles.length > 0 && handles.every((handle) => isExternalPath(handle.path) && handle.kind !== k.PropertySignature && handle.kind !== k.PropertyDeclaration);
}

/**
 * Whether a call whose functions were not found runs code of the project the compiler
 * cannot follow: not a library's or the language's (declared in a `.d.ts`), the generated
 * module's, `super`, or a parameter of `container`: what its callers pass there is
 * followed at each call (see `HandedRun`), and in its own window it is the development
 * check's, as any function a caller hands in.
 */
export function unfollowedCallee(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression, unknown: boolean, container: Ast.Node | undefined): boolean {
  const k = mod.kind;
  const callee = skipOuter(mod, call.expression);
  if (callee.kind === k.SuperKeyword || call.kind === k.NewExpression) return false;
  if (container && isFnNode(mod, container) && ownParamPath(mod, callee, container as FnNode)) return false;
  if (unknown) return true;
  return !libraryFunction(mod, callee);
}

/** The project functions at `path` below a value (`{ cb: (v) => ... }` at `cb`), as `functionsOf` finds them. */
export function functionsAt(mod: ModuleAnalysis, value: Ast.Node, path: readonly string[]): FnNode[] {
  let values: Ast.Node[] = [value];
  for (const step of path) values = values.flatMap((held) => propertyValues(mod, held, step).values);
  return values.flatMap((held) => functionsOf(mod, held));
}

/**
 * The function a built-in runs for a call, with `this` and the arguments it is given:
 * `f.call(self, ...args)`; for `f.apply(self, list)` and `Reflect.apply(f, self, list)`
 * the arguments are not known (undefined).
 */
export function invokedBy(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression): { fn: Ast.Node; self: Ast.Node | undefined; args: readonly Ast.Node[] | undefined } | undefined {
  const k = mod.kind;
  if (call.kind !== k.CallExpression) return undefined;
  const member = calleeMember(mod, call.expression);
  if (!member || (member.name !== 'call' && member.name !== 'apply')) return undefined;
  const target = calleeTarget(mod, call.expression);
  const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
  if (handle && !isExternalPath(handle.path)) return undefined;
  const args = call.arguments ?? [];
  if (member.receiver.kind === k.Identifier && (member.receiver as Ast.Identifier).text === 'Reflect') {
    return member.name === 'apply' && args[0] ? { fn: args[0], self: args[1], args: undefined } : undefined;
  }
  return member.name === 'call' ? { fn: member.receiver, self: args[0], args: args.slice(1) } : { fn: member.receiver, self: args[0], args: undefined };
}

/** The project classes `new` makes an instance of: the class, and those it extends. */
/**
 * The class a `const` of the project holds: a class expression written there (`const Done =
 * class extends Base {}`), or the one class expression a function of the project returns
 * (`const Done = WithDone(Base)`, a mixin).
 */
function heldClass(mod: ModuleAnalysis, symbol: Sync.Symbol | undefined): Ast.ClassLikeDeclaration | undefined {
  const k = mod.kind;
  const handle = symbol?.declarations.find((declaration) => declaration.kind === k.VariableDeclaration);
  const variable = handle && !isExternalPath(handle.path) ? handle.resolve() as Ast.VariableDeclaration | undefined : undefined;
  if (!variable?.initializer || !isConstName(mod, variable.name)) return undefined;
  const value = skipOuter(mod, variable.initializer);
  if (value.kind === k.ClassExpression) return value as Ast.ClassLikeDeclaration;
  if (value.kind !== k.CallExpression) return undefined;
  const [fn, ...others] = calleeBodies(mod, value as Ast.CallExpression);
  const returned = fn && !others.length ? returnedExpressions(mod, fn) : undefined;
  const classes = (returned ?? []).map((expression) => skipOuter(mod, expression));
  return classes.length === 1 && classes[0]!.kind === k.ClassExpression ? classes[0] as Ast.ClassLikeDeclaration : undefined;
}

export function classesOf(mod: ModuleAnalysis, callee: Ast.Node): Ast.ClassLikeDeclaration[] {
  const k = mod.kind;
  const out: Ast.ClassLikeDeclaration[] = [];
  let node: Ast.Node | undefined = callee;
  for (let depth = 0; node && depth < 8; depth++) {
    const symbol: Sync.Symbol | undefined = calleeTarget(mod, node)?.symbol;
    const handle: Sync.Symbol['declarations'][number] | undefined = symbol?.declarations.find((declaration) => declaration.kind === k.ClassDeclaration || declaration.kind === k.ClassExpression);
    const declaration: Ast.ClassLikeDeclaration | undefined = handle && !isExternalPath(handle.path) ? handle.resolve() as Ast.ClassLikeDeclaration | undefined
      : heldClass(mod, symbol);
    if (!declaration || out.some((other) => same(other, declaration))) break;
    out.push(declaration);
    const heritage: Ast.HeritageClause | undefined = declaration.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword);
    node = (heritage?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
  }
  return out;
}

/**
 * What an instance of the first of `chain` (a class, then those it extends: `classesOf`)
 * holds under a member name: the method, a field's initializer, or what a getter returns, of the nearest class
 * that declares it. `unknown` for a getter with a setter, a parameter property, a field a constructor
 * or method assigns, or a class that extends one out of sight without declaring it;
 * undefined for no class of the project.
 */
export function classMember(mod: ModuleAnalysis, chain: readonly Ast.ClassLikeDeclaration[], name: string): Ast.Node | readonly Ast.Node[] | 'unknown' | undefined {
  const k = mod.kind;
  if (!chain.length) return undefined;
  const isStatic = (member: Ast.Node) => !!(member as { modifiers?: readonly Ast.Node[] }).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword);
  for (const cls of chain) {
    // `this.render = ...` anywhere in the class: what it holds depends on when.
    let assigned = false;
    const visit = (node: Ast.Node): void => {
      if (assigned) return;
      if (isAssignment(mod, node)) {
        const left = calleeMember(mod, skipOuter(mod, node.left));
        if (left?.receiver.kind === k.ThisKeyword && left.name === name) assigned = true;
      }
      node.forEachChild(visit);
    };
    cls.forEachChild(visit);
    if (assigned) return 'unknown';
    for (const member of cls.members) {
      if (member.kind === k.Constructor) {
        const property = (member as Ast.ConstructorDeclaration).parameters.find((parameter) =>
          (parameter as { modifiers?: readonly Ast.Node[] }).modifiers?.length && parameter.name.kind === k.Identifier && (parameter.name as Ast.Identifier).text === name);
        if (property) return 'unknown';
        continue;
      }
      if (isStatic(member) || nameOfProperty(mod, (member as Ast.MethodDeclaration).name) !== name) continue;
      if (member.kind === k.MethodDeclaration) {
        const fn = implementationOf(mod, member as FnNode);
        return fn?.body ? fn : 'unknown';
      }
      if (member.kind === k.PropertyDeclaration) return (member as Ast.PropertyDeclaration).initializer ?? 'unknown';
      // `get render() { return renderDone; }`: what it returns, unless a setter of the name may keep anything.
      if (member.kind === k.GetAccessor && !cls.members.some((other) => other.kind === k.SetAccessor && !isStatic(other) &&
          nameOfProperty(mod, (other as Ast.SetAccessorDeclaration).name) === name)) {
        return returnedExpressions(mod, member as Ast.GetAccessorDeclaration) ?? 'unknown';
      }
      return 'unknown';
    }
  }
  // Not declared by the classes of the project it extends: one out of sight may.
  const last = chain.at(-1)!;
  return last.heritageClauses?.some((clause) => clause.token === k.ExtendsKeyword) ? 'unknown' : undefined;
}

/** Whether a value may be a `Map` or `Set`, whose `size` its methods change. */
export function isCollection(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const symbol = mod.checker.getNonNullableType(typeAt(mod, node)).getSymbol();
  return !!symbol && ['Map', 'Set', 'WeakMap', 'WeakSet'].includes(symbol.name);
}

/**
 * The writes of a project function run at `at` (a call, or a getter or setter of
 * `access`), on the objects it is handed: what it writes under a parameter lands on
 * the argument, under `this` on `self` (nothing for a new object), anything else on
 * an object this module cannot name.
 */
export function summaryWrites(mod: ModuleAnalysis, 
  fn: FnNode,
  at: Ast.Node,
  self: Ast.Node | undefined,
  args: readonly Ast.Node[],
  site: Ast.Node | undefined,
  later: boolean,
  made: boolean,
  pending: Set<string>,
  add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
  unknownArgs = false,
): void {
  const k = mod.kind;
  const summary = mod.host.fieldWritesFor(fn);
  for (const key of summary.pending ?? []) pending.add(key);
  if (!summary.writes.length) return;
  // An async function's writes after its first `await` happen when it resumes, unless the caller waits for it here.
  let awaited: Ast.Node = at;
  while (awaited.parent && isWrapper(mod, awaited.parent)) awaited = awaited.parent;
  const waits = awaited.parent?.kind === k.AwaitExpression;
  const resumes = !(fn as Ast.FunctionExpression).asteriskToken && !!fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword);
  for (const write of summary.writes) {
    const afterwards = !!write.later && !waits;
    const extra: Partial<FieldSite> = { inner: write.text, ...(afterwards && resumes ? { resumes: at } : {}), ...(write.assumed ? { assumed: true as const } : {}) };
    const when = later || afterwards;
    const target = write.target;
    if (!target) add(write.names, undefined, at, site, when, extra);
    else if ('binding' in target) add(write.names, undefined, at, site, when, { ...extra, place: { root: target.binding, path: target.path } });
    else if ('self' in target) {
      if (made) continue; // `new C()`: `this` is the new object
      if (self) add(write.names, self, at, site, when, { ...extra, path: target.self });
    } else if (unknownArgs) {
      add(write.names, undefined, at, site, when, extra);
    } else {
      for (const { receiver, path } of argumentsFor(mod, fn, args, target)) add(write.names, receiver, at, site, when, { ...extra, path });
    }
  }
}

/** The arguments a parameter write lands on, with the path below each (`*`: an element of a spread list). */
export function argumentsFor(mod: ModuleAnalysis, 
  fn: FnNode,
  passed: readonly Ast.Node[],
  target: { readonly param: number; readonly path: readonly string[]; readonly rest?: true },
): { receiver: Ast.Node | undefined; path: readonly string[] }[] {
  const k = mod.kind;
  const args = passed.flatMap((arg) => {
    if (arg.kind !== k.SpreadElement) return [arg];
    const list = skipOuter(mod, (arg as Ast.SpreadElement).expression);
    const elements = list.kind === k.ArrayLiteralExpression ? (list as Ast.ArrayLiteralExpression).elements : undefined;
    return elements && !elements.some((element) => element.kind === k.SpreadElement || element.kind === k.OmittedExpression) ? [...elements] : [arg];
  });
  const spread = args.findIndex((arg) => arg.kind === k.SpreadElement);
  const out: { receiver: Ast.Node | undefined; path: readonly string[] }[] = [];
  const last = target.rest ? Math.max(args.length - 1, target.param) : target.param;
  for (let index = target.param; index <= last; index++) {
    // From a spread on, positions are not counted: any argument from there may be it.
    if (spread >= 0 && index >= spread) {
      for (const arg of args.slice(spread)) {
        out.push(arg.kind === k.SpreadElement ? { receiver: (arg as Ast.SpreadElement).expression, path: ['*', ...target.path] } : { receiver: arg, path: target.path });
      }
      break;
    }
    const arg = args[index];
    if (arg) out.push({ receiver: arg, path: target.path });
    else if (!target.rest) {
      // Not passed: the parameter's default, made for this call when it is a literal.
      const initializer = fn.parameters[index]?.initializer;
      const made = initializer && [k.ObjectLiteralExpression, k.ArrayLiteralExpression, k.NewExpression].includes(skipOuter(mod, initializer).kind);
      if (initializer && !made) out.push({ receiver: undefined, path: target.path });
    }
  }
  return out;
}

/**
 * What a function of this module writes, as its callers see it (see `FieldWrites`):
 * each write of its own and of what it calls, on an object it did not make itself,
 * by the parameter or `this` it is under where it can tell.
 */
export function fieldWrites(mod: ModuleAnalysis, fn: FnNode): FieldWrites {
  const k = mod.kind;
  const key = keyOf(fn);
  const known = mod.fieldSummaries.get(key);
  if (known) return known;
  if ((fn as Ast.Node).kind === k.ClassDeclaration || (fn as Ast.Node).kind === k.ClassExpression) {
    return initializerWrites(mod, fn as unknown as Ast.ClassLikeDeclaration);
  }
  const out = mod.writeCycles.summarize(key, {
    scan: () => scanFieldWrites(mod, fn),
    callsNow: () => callsNowIn(mod, fn),
    unknownWrites: (kind) => unknownWrites(mod, fn, kind),
  });
  if (!out.pending) mod.fieldSummaries.set(key, out);
  return out;
}

/** Writes under every parameter and `this`, for a recursive call whose summary is unfinished. */
function unknownWrites(mod: ModuleAnalysis, fn: FnNode, kind: 'assumed' | 'closed'): FieldWrite[] {
  const assumed = kind === 'assumed';
  const text = `\`${functionName(mod, fn) ?? 'a function'}(...)\` at ${mod.host.position(fn)}`;
  const common = {
    names: ANY_NAMES,
    text,
    ...(assumed ? { assumed: true as const } : {}),
    ...(assumed && mayRunLater(mod, fn) ? { later: true as const } : {}),
  };
  const writes: FieldWrite[] = fn.parameters.map((parameter, param) => ({
    ...common,
    target: { param, path: [], ...(parameter.dotDotDotToken ? { rest: true as const } : {}) },
  }));
  writes.push({ ...common, target: { self: [] } });
  return writes;
}

/** One pass over the body, using the current summaries of the functions it calls. */
function scanFieldWrites(mod: ModuleAnalysis, fn: FnNode) {
  const { sites, pending: used } = fieldSitesIn(mod, fn);
  const pending = new Set(used);
  const merged = new Map<string, FieldWrite>();
  for (const site of sites) {
    // Assigning a binding changes no object (see `checkHoist` for the binding itself).
    if (site.binding) continue;
    const later = !!site.later || !same(functionOf(mod, site.site), fn) || afterSuspension(mod, fn, site.site) ||
      !!(fn as Ast.FunctionDeclaration).asteriskToken;
    const target = writeTarget(mod, fn, site, later);
    if (target === 'new') continue;
    const text = site.inner ?? `\`${codeLine(mod, site.at)}\` at ${mod.host.position(site.at)}`;
    mergeWrite(merged, { names: site.names, ...(target ? { target } : {}), ...(later ? { later: true as const } : {}), text, ...(site.assumed ? { assumed: true as const } : {}) });
  }
  const runs = runsIn(mod, fn, pending);
  return { writes: [...merged.values()], runs, pending };
}

/**
 * What the field initializers of a class write when `new` makes an instance: writes
 * under `this` are of the new object; any other lands on an object callers cannot name.
 */
function initializerWrites(mod: ModuleAnalysis, declaration: Ast.ClassLikeDeclaration): FieldWrites {
  const k = mod.kind;
  const key = keyOf(declaration);
  const outer = functionOf(mod, declaration);
  const pending = new Set<string>();
  const merged = new Map<string, FieldWrite>();
  for (const member of declaration.members) {
    const initializer = member.kind === k.PropertyDeclaration ? (member as Ast.PropertyDeclaration).initializer : undefined;
    if (!initializer || (member as Ast.PropertyDeclaration).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword)) continue;
    const found = fieldSitesIn(mod, member);
    for (const used of found.pending) pending.add(used);
    for (const site of found.sites) {
      if (site.binding) continue;
      const home = functionOf(mod, site.site);
      const later = !!site.later || !(home ? same(home, outer) : !outer);
      if (site.receiver) {
        const { root } = chainOf(mod, site.receiver);
        const owner = root.kind === k.ThisKeyword ? functionOf(mod, root) : undefined;
        const self = root.kind === k.ThisKeyword && (owner ? same(owner, outer) || owner.parent?.kind === k.PropertyDeclaration : !outer);
        if (self || differs(mod, site.receiver, site.path ?? [], { roots: NO_ROOTS, at: site.site })) continue;
      }
      const id = String(later);
      const before = merged.get(id);
      if (before) merged.set(id, { ...before, names: unionNames(before.names, site.names) });
      else merged.set(id, { names: site.names, ...(later ? { later: true as const } : {}), text: site.inner ?? `\`${codeLine(mod, site.at)}\` at ${mod.host.position(site.at)}` });
    }
  }
  const out: FieldWrites = { writes: [...merged.values()], callsNow: [], ...(pending.size ? { pending } : {}) };
  if (!pending.size) mod.fieldSummaries.set(key, out);
  return out;
}

/** Whether code of a function may run after it returns: it suspends, is a generator, or makes functions or classes. */
function mayRunLater(mod: ModuleAnalysis, fn: FnNode): boolean {
  const k = mod.kind;
  if ((fn as Ast.FunctionDeclaration).asteriskToken || fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword)) return true;
  let found = false;
  const visit = (node: Ast.Node) => {
    if (found) return;
    if (isFunctionBoundary(mod, node) || node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) found = true;
    else node.forEachChild(visit);
  };
  fn.body?.forEachChild(visit);
  return found;
}

