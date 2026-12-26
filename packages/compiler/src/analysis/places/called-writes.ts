/**
 * What a call may write: through its arguments, through what they hold, by the functions it runs, and by code out of
 * sight.
 */
import type { FieldSite, FnNode } from '../analysis-types.ts';
import { LIST_NAMES } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { ARRAY_CALLBACKS, ARRAY_MUTATORS, COLLECTION_MUTATORS, isExternalPath, OBJECT_MUTATORS, REFLECT_MUTATORS } from '../builtins.ts';
import type { PropertyNames } from '../../checker/facts.ts';
import { ANY_NAMES } from '../field-writes.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, skipOuter } from '../syntax-helpers.ts';
import { calleeTarget } from '../returns/settled-bindings.ts';
import { mutatorNames, namedBy } from './field-sites.ts';
import { calleeBodies, functionsOf, implementationOf, mayBeList } from '../fragment-arguments.ts';
import { argumentsFor, classesOf, functionsAt, invokedBy, isCollection, summaryWrites, unfollowedCallee, writersOf } from './called-classes.ts';
import { valueCallees } from '../callbacks/function-values.ts';
import { isListValue } from '../resolution/member-types.ts';
import { placeOf } from './storage.ts';
import { declarationOf, typeAt } from '../checker-access.ts';
import { isConstName } from '../bindings/assignments.ts';
import { mayBeObject } from './defaults.ts';

/** The writes a call makes: a built-in's on its argument or the array, a project function's (see `fieldWrites`). */
export function callWrites(mod: ModuleAnalysis, 
  call: Ast.CallExpression | Ast.NewExpression,
  site: Ast.Node | undefined,
  later: boolean,
  pending: Set<string>,
  add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
  container?: Ast.Node,
): void {
  const k = mod.kind;
  const args = call.arguments ?? [];
  const callee = skipOuter(mod, call.expression);
  const target = calleeTarget(mod, callee);
  if (target?.receiver) {
    const name = target.text;
    const owner = calleeTarget(mod, target.receiver);
    const mutators = owner?.text === 'Object' ? OBJECT_MUTATORS : owner?.text === 'Reflect' ? REFLECT_MUTATORS : undefined;
    if (owner && mutators?.has(name) && args[0]) {
      const handle = owner.symbol && (owner.symbol.valueDeclaration ?? owner.symbol.declarations[0]);
      if (!handle || isExternalPath(handle.path)) {
        add(mutatorNames(mod, name, args), args[0], call, site, later);
        return;
      }
    }
    const builtin = (() => {
      const handle = target.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
      return !handle || isExternalPath(handle.path);
    })();
    if (builtin && ARRAY_MUTATORS.has(name) && mayBeList(mod, target.receiver)) {
      add(LIST_NAMES, target.receiver, call, site, later);
      return;
    }
    if (builtin && COLLECTION_MUTATORS.has(name) && isCollection(mod, target.receiver)) {
      add(namedBy(mod, 'size'), target.receiver, call, site, later);
      return;
    }
  }
  // `g()` of `const g = f.bind(self, a)`, `f.bind(self, a)()`: `f` runs with `a` first.
  const bound = call.kind === k.CallExpression ? boundOf(mod, call.expression) : undefined;
  if (bound) {
    const writers = writersOf(mod, bound.fn, container);
    for (const fn of writers.fns) summaryWrites(mod, fn, call, bound.self, [...bound.args, ...args], site, later, false, pending, add);
    if (writers.unknown) unfollowedWrites(mod, call, [...bound.args, ...args], site, later, add);
    return;
  }
  // `f.call(self, ...args)`, `f.apply(self, args)`, `Reflect.apply(f, self, args)`: `f` runs.
  const invoked = invokedBy(mod, call);
  if (invoked) {
    const writers = writersOf(mod, invoked.fn, container);
    for (const fn of writers.fns) {
      summaryWrites(mod, fn, call, invoked.self, invoked.args ?? [], site, later, false, pending, add, !invoked.args);
    }
    // `f.apply(self, list)`: each element of the list.
    if (writers.unknown) unfollowedWrites(mod, call, invoked.args ?? args.slice(1), site, later, add, !invoked.args);
    return;
  }
  const self = call.kind === k.NewExpression ? undefined : target?.receiver;
  // Every function the callee may be (`box[flag ? 'a' : 'b'](p)`), as for what it reads; not the one the checker names.
  const values = call.kind === k.CallExpression ? valueCallees(mod, call as Ast.CallExpression) : undefined;
  const callees = values ? (values.unknown ? [] : values.fns.map((fn) => implementationOf(mod, fn) ?? fn)) : calleeBodies(mod, call);
  for (const fn of callees) summaryWrites(mod, fn, call, self, args, site, later, call.kind === k.NewExpression, pending, add);
  // A function the compiler cannot follow (a value typed any, an element of a list, what a parameter of another function
  // holds): it may write any property of what it is handed. (A library's sees it too: the development check's, see
  // `opaqueCall` for a guard. A parameter of the function summarized is followed at its callers, see `HandedRun`.)
  if (!callees.length && unfollowedCallee(mod, call, !!values?.unknown, container)) unfollowedWrites(mod, call, args, site, later, add);
  // A function the call is handed that a callee runs with objects it was given: what it
  // writes under its parameters lands on those (`apply(p, (v) => v.n++)` writes `p.n`).
  for (const fn of callees) runWrites(mod, fn, call, args, site, later, pending, add, container);
  // `new C()` also runs the field initializers of `C` and of the classes it extends.
  if (call.kind === k.NewExpression) {
    for (const made of classesOf(mod, callee)) summaryWrites(mod, made as unknown as FnNode, call, undefined, [], site, later, true, pending, add);
  }
  // Functions handed to the call by name (those written here are visited where they
  // are) run when it calls them, with objects this module cannot name: right away for
  // an array method or a project function that calls them before it returns, else at
  // any time.
  const member = calleeMember(mod, callee);
  const arrayMethod = !!member && ARRAY_CALLBACKS.has(member.name ?? '') && isListValue(mod, member.receiver);
  args.forEach((arg, index) => {
    const held = skipOuter(mod, arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg);
    const values: Ast.Node[] = held.kind === k.ObjectLiteralExpression
      ? (held as Ast.ObjectLiteralExpression).properties.flatMap((property): Ast.Node[] =>
        property.kind === k.PropertyAssignment ? [(property as Ast.PropertyAssignment).initializer]
          : property.kind === k.ShorthandPropertyAssignment ? [(property as Ast.ShorthandPropertyAssignment).name] : [])
      : [held];
    for (const value of values) {
      const node = skipOuter(mod, value);
      if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) continue;
      const now = same(value, held) && arg.kind !== k.SpreadElement && (arrayMethod || (callees.some((fn) =>
        mod.host.fieldWritesFor(fn).callsNow.some((entry) => entry.index === index && !entry.path.length))));
      // `items.forEach(bump)`: what it writes of its element parameter lands on the list's elements.
      const elements = arrayMethod && index === 0 && now ? placeOf(mod, member!.receiver, ['*']) : undefined;
      const param = member?.name?.startsWith('reduce') ? 1 : 0;
      for (const fn of functionsOf(mod, node)) {
        handedWrites(mod, fn, call, site, later || !now, pending, add);
        if (!elements) continue;
        for (const write of mod.host.fieldWritesFor(fn).writes) {
          const target = write.target;
          if (write.assumed || !target || !('param' in target) || target.param !== param || target.rest) continue;
          add(write.names, undefined, call, site, later || !!write.later, { inner: write.text, place: { root: elements.root, path: [...elements.path, ...target.path] } });
        }
      }
    }
  });
}

/** The writes of a function handed on as a value, which runs with objects this module cannot name. */
export function handedWrites(mod: ModuleAnalysis, 
  fn: FnNode,
  at: Ast.Node,
  site: Ast.Node | undefined,
  later: boolean,
  pending: Set<string>,
  add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
): void {
  const summary = mod.host.fieldWritesFor(fn);
  for (const key of summary.pending ?? []) pending.add(key);
  for (const write of summary.writes) {
    const place = write.target && 'binding' in write.target ? { place: { root: write.target.binding, path: write.target.path } } : {};
    add(write.names, undefined, at, site, later || !!write.later, { inner: write.text, ...place });
  }
}

/**
 * What the functions handed to a call of `callee` write under their parameters, where
 * the callee runs them with objects it was given (see `HandedRun`): on the arguments of
 * the call those are, at the path below them. A parameter the callee runs a function
 * with an object its callers cannot name is not one of them: such a write is an
 * object's this module cannot name (see `handedWrites`), as before.
 */
function runWrites(mod: ModuleAnalysis, 
  callee: FnNode,
  call: Ast.CallExpression | Ast.NewExpression | Ast.TaggedTemplateExpression,
  args: readonly Ast.Node[],
  site: Ast.Node | undefined,
  later: boolean,
  pending: Set<string>,
  add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
  container?: Ast.Node,
): void {
  const k = mod.kind;
  const runs = mod.host.fieldWritesFor(callee).runs;
  if (!runs?.length) return;
  const spread = args.findIndex((arg) => arg.kind === k.SpreadElement);
  for (const run of runs) {
    // Behind a spread, which argument is the function is not known.
    if (spread >= 0 && spread <= run.index) continue;
    const value = args[run.index];
    if (!value) continue;
    // `apply(p, bump.bind(null, q))`: what it is bound to comes first, from this module.
    const bound = run.path.length ? undefined : boundOf(mod, value);
    const before = bound?.args ?? [];
    const unbound = before.findIndex((arg) => arg.kind === k.SpreadElement);
    // A function below the depth a ring's summary keeps: one the compiler does not follow.
    const writers = run.deep ? { fns: [], unknown: true } : run.path.length ? { fns: functionsAt(mod, value, run.path), unknown: false } : writersOf(mod, bound?.fn ?? value, container);
    if (writers.unknown) {
      // A function the compiler cannot follow, run with what the call was given: it may write any of it.
      const given = [...before, ...run.args.flatMap((passed) => {
        if (!passed || 'binding' in passed) return [];
        return argumentsFor(mod, callee, args, { param: passed.param, path: passed.path }).flatMap(({ receiver }) => (receiver ? [receiver] : []));
      })];
      unfollowedWrites(mod, call, given, site, later || !!run.later, add);
    }
    for (const fn of writers.fns) {
      const summary = mod.host.fieldWritesFor(fn);
      for (const key of summary.pending ?? []) pending.add(key);
      for (const write of summary.writes) {
        const target = write.target;
        if (write.assumed || !target || !('param' in target)) continue;
        const last = target.rest ? Math.max(before.length + run.args.length - 1, target.param) : target.param;
        for (let index = target.param; index <= last; index++) {
          const when = later || !!run.later || !!write.later;
          if (unbound >= 0 && index >= unbound) {
            // Behind a spread of what it is bound to: any of those, or what the callee passes.
            for (const arg of before.slice(unbound)) {
              const spread = arg.kind === k.SpreadElement;
              add(write.names, spread ? (arg as Ast.SpreadElement).expression : arg, call, site, when, { inner: write.text, path: spread ? ['*', ...target.path] : target.path });
            }
            continue;
          }
          if (index < before.length) {
            add(write.names, before[index], call, site, when, { inner: write.text, path: target.path });
            continue;
          }
          const passed = run.args[index - before.length];
          if (!passed) continue;
          // Anything below the depth a ring's summary keeps: any name there.
          const path = passed.deep ? passed.path : [...passed.path, ...target.path];
          const names = passed.deep ? ANY_NAMES : write.names;
          if ('binding' in passed) {
            add(names, undefined, call, site, when, { inner: write.text, place: { root: passed.binding, path } });
            continue;
          }
          for (const { receiver, path: below } of argumentsFor(mod, callee, args, { param: passed.param, path })) {
            add(names, receiver, call, site, when, { inner: write.text, path: below });
          }
        }
      }
    }
  }
}

/**
 * The writes a tagged template makes (`tag\`${p}\``): its tag's, as a call's (see `callWrites`) with the strings
 * (a new list) and then each substitution, of every function the tag may be; one the compiler cannot follow may
 * write any property of each substitution.
 */
export function tagWrites(mod: ModuleAnalysis, 
  call: Ast.TaggedTemplateExpression,
  site: Ast.Node | undefined,
  later: boolean,
  pending: Set<string>,
  add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
  container?: Ast.Node,
): void {
  const k = mod.kind;
  const values = call.template.kind === k.TemplateExpression ? (call.template as Ast.TemplateExpression).templateSpans.map((span) => span.expression) : [];
  const args = [call.template, ...values];
  const self = calleeTarget(mod, skipOuter(mod, call.tag))?.receiver;
  const writers = writersOf(mod, call.tag, container);
  for (const fn of writers.fns) summaryWrites(mod, fn, call, self, args, site, later, false, pending, add);
  if (writers.unknown) unfollowedWrites(mod, call, values, site, later, add);
  for (const fn of writers.fns) runWrites(mod, fn, call, args, site, later, pending, add, container);
}

/**
 * `f.bind(self, ...args)` with the built-in `bind`, or a `const` that holds one: the
 * function, and the `this` and the first arguments it runs with.
 */
export function boundOf(mod: ModuleAnalysis, value: Ast.Node, depth = 0): { fn: Ast.Node; self: Ast.Node | undefined; args: readonly Ast.Node[] } | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, value);
  if (node.kind === k.Identifier) {
    const declaration = declarationOf(mod, node);
    if (depth > 4 || declaration?.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    return variable.initializer && isConstName(mod, variable.name) ? boundOf(mod, variable.initializer, depth + 1) : undefined;
  }
  if (node.kind !== k.CallExpression) return undefined;
  const call = node as Ast.CallExpression;
  const member = calleeMember(mod, call.expression);
  if (member?.name !== 'bind') return undefined;
  const target = calleeTarget(mod, call.expression);
  const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
  if (handle && !isExternalPath(handle.path)) return undefined;
  const [self, ...args] = call.arguments;
  if (self?.kind === k.SpreadElement) return undefined;
  return { fn: member.receiver, self, args };
}

/**
 * What a function the compiler cannot follow may write, run at `call` with `given`: any
 * property of each object (of each element, for a list it is given as `elements`).
 */
function unfollowedWrites(mod: ModuleAnalysis, 
  call: Ast.CallExpression | Ast.NewExpression | Ast.TaggedTemplateExpression,
  given: readonly Ast.Node[],
  site: Ast.Node | undefined,
  later: boolean,
  add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
  elements = false,
): void {
  const k = mod.kind;
  const text = `a function the compiler cannot follow, called at ${mod.host.position(call)}`;
  for (const arg of given) {
    const spread = arg.kind === k.SpreadElement || elements;
    const value = arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg;
    if (mayBeObject(mod, typeAt(mod, value))) add(ANY_NAMES, value, call, site, later, { inner: text, ...(spread ? { path: ['*'] } : {}) });
  }
}

