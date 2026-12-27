/**
 * Hooks of the framework by name, signals, and bindings resolved in rounds where a function calls itself.
 */
import { dirname } from 'node:path';
import { type CalleeTarget, type FnNode, type Value } from '../analysis-types.ts';
import { dedupeTargets } from '../analyze-functions.ts';
import { CYCLE, EMPTY, RENDER_HOOK_PACKAGES, RENDER_HOOKS, SIGNAL_MODULE, SIGNAL_PATH, SIGNAL_TYPES } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { type BindingRound, reportEndless } from '../bindings/held-state.ts';
import { isExternalPath, isPackagePath } from '../builtins.ts';
import { MANIFESTS } from '../../shared/own-packages.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { declarationOf, symbolAt, symbolReferences, typeAt } from '../checker-access.ts';
import { calleeMember, isFunctionBoundary, isFunctionLiteral, literalKey, skipOuter, textOf } from '../syntax-helpers.ts';
import { computedNames } from '../places/passed-arguments.ts';
import { isConstName, writesOf } from '../bindings/assignments.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { isListValue } from '../resolution/member-types.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { isEmptyLiteral, saysNothingYet } from '../resolution/traced-values.ts';
import { resolveBindingElement, resolveVariable, withWrites } from '../bindings/variables.ts';
import { resolveParameter } from '../bindings/parameters.ts';
import { withFills } from '../bindings/list-fills.ts';
import { isNullish } from '../contexts/context-readers.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { OwedSet } from '../../checker/text-reads.ts';

/**
 * The name of a library hook that keeps a value across renders (`useState`,
 * `useRef`, `useContext`, a store's hook). Hooks that recompute from the current
 * render's values are not among them.
 */
export function stateHook(mod: ModuleAnalysis, callee: Ast.Node): string | undefined {
  const name = hookName(mod, callee);
  if (!name || !/^use[A-Z0-9]/.test(name) || RENDER_HOOKS.has(name)) return undefined;
  return name;
}

/**
 * The name a callee is declared with, through imports and re-exports under another
 * name (`useState as state`), namespaces (`R.state`), keys (`R['state']`, `R[key]`)
 * and `const` aliases (see `calleeTarget`).
 */
export function hookName(mod: ModuleAnalysis, callee: Ast.Node): string | undefined {
  const target = calleeTarget(mod, callee);
  if (!target) return undefined;
  const name = target.symbol?.name ?? target.text;
  if (RENDER_HOOKS.has(name) && target.symbol && !isRenderHook(mod, target.symbol)) return undefined;
  return name;
}

/**
 * Whether a function named as a render hook (`RENDER_HOOKS`) is React's or Preact's: every declaration of it is in a
 * `.d.ts` file of one of their packages (`RENDER_HOOK_PACKAGES`, by the name of the package.json above it), or in a
 * `.d.ts` file of the project. A function written with a body is never one, wherever it is and however it is named:
 * its code is followed as any function's (a project `useMemo` that wraps or copies what it is given). A hook of
 * another package by that name is a library's function the compiler does not know. What is left: a `.d.ts` of the
 * project that declares a function by a render hook's name is trusted to be the hook, its code not seen.
 */
function isRenderHook(mod: ModuleAnalysis, symbol: Sync.Symbol): boolean {
  const declarations = symbol.declarations;
  // (A package's file by `isPackagePath`: `isExternalPath` also takes the project's own `.d.ts` files, which here are the project's.)
  return declarations.length > 0 && declarations.every((handle) => /\.d\.[cm]?ts$/.test(handle.path) &&
    (!isPackagePath(handle.path) || RENDER_HOOK_PACKAGES.has(MANIFESTS.nearest(dirname(handle.path))?.name ?? '')));
}

/**
 * Whether `name` (the `value` of `count.value`, the `peek` of `count.peek()`) is a member
 * of a `@preact/signals` signal, recognised by the symbol it resolves to: declared by a
 * signal class or interface of a signals module (for a union, by every member).
 */
export function isSignalMember(mod: ModuleAnalysis, name: Ast.Node): boolean {
  const k = mod.kind;
  if (name.kind !== k.Identifier) return false;
  const text = (name as Ast.Identifier).text;
  if (text !== 'value' && text !== 'peek') return false;
  const key = keyOf(name);
  const known = mod.signalMembers.get(key);
  if (known !== undefined) return known;
  const symbol = symbolAt(mod, name);
  const result = !!symbol && symbol.declarations.length > 0 && symbol.declarations.every((handle) => {
    const declaration = handle.resolve();
    const owner = declaration?.parent;
    if (!owner || (owner.kind !== k.ClassDeclaration && owner.kind !== k.InterfaceDeclaration)) return false;
    const ownerName = (owner as Ast.ClassDeclaration).name;
    if (!ownerName || !SIGNAL_TYPES.has(ownerName.text)) return false;
    if (SIGNAL_PATH.test(handle.path)) return true;
    for (let node: Ast.Node | undefined = owner.parent; node; node = node.parent) {
      if (node.kind !== k.ModuleDeclaration) continue;
      const moduleName = (node as Ast.ModuleDeclaration).name;
      return moduleName.kind === k.StringLiteral && SIGNAL_MODULE.test((moduleName as Ast.StringLiteral).text);
    }
    return false;
  });
  mod.signalMembers.set(key, result);
  return result;
}

/**
 * A read of a signal's current value, `count.value` or `count.peek()`: the signal
 * (`count`), or undefined. Signals are state: what a component reads of them is known
 * when its query starts, and writing them renders it again. The one place that decides
 * what a signal read is.
 */
export function signalRead(mod: ModuleAnalysis, expression: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  let node = skipOuter(mod, expression);
  if (node.kind === k.CallExpression) {
    const call = node as Ast.CallExpression;
    if (call.arguments.length || call.questionDotToken) return undefined;
    node = skipOuter(mod, call.expression);
    if (node.kind !== k.PropertyAccessExpression || (node as Ast.PropertyAccessExpression).name.text !== 'peek') return undefined;
  } else if (node.kind !== k.PropertyAccessExpression || (node as Ast.PropertyAccessExpression).name.text !== 'value') {
    return undefined;
  }
  const access = node as Ast.PropertyAccessExpression;
  return isSignalMember(mod, access.name) ? access.expression : undefined;
}

/**
 * What a callee names, as every classification of calls sees it (library hooks,
 * project hooks, built-in mutators): the binding or property it reads through dots
 * (`o.f`), literal brackets (`o['f']`), keys the checker knows are one string
 * (`o[key]` with `const key = 'f'`) and `const` aliases (`const f = o.f`), with its
 * symbol through imports, namespaces and re-exports. `receiver` is what a property is
 * read from. Undefined for a callee that names nothing the compiler can tell.
 * Calls of project functions take only `literal` keys and no destructuring: the
 * function's module finds its call sites by syntax (see `Compiler.callsThrough`), and
 * both have to agree.
 */
export function calleeTarget(mod: ModuleAnalysis, callee: Ast.Node, keys: 'literal' | 'typed' = 'typed', depth = 0): CalleeTarget | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, callee);
  let name: Ast.Node;
  let text: string | undefined;
  let receiver: Ast.Node | undefined;
  let literal = true;
  if (node.kind === k.Identifier) {
    name = node;
    text = (node as Ast.Identifier).text;
  } else if (node.kind === k.PropertyAccessExpression) {
    name = (node as Ast.PropertyAccessExpression).name;
    text = (name as Ast.Identifier).text;
    receiver = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
  } else if (node.kind === k.ElementAccessExpression) {
    name = skipOuter(mod, (node as Ast.ElementAccessExpression).argumentExpression);
    receiver = skipOuter(mod, (node as Ast.ElementAccessExpression).expression);
    text = literalKey(mod, name);
    if (text === undefined && keys === 'typed') {
      literal = false;
      const names = computedNames(mod, name);
      text = names?.length === 1 ? names[0] : undefined;
    }
  } else {
    return undefined;
  }
  if (text === undefined) return undefined;
  let symbol = literal ? symbolAt(mod, name) : undefined;
  if (!symbol && receiver) symbol = mod.facts.propertySymbol(typeAt(mod, receiver), text);
  if (symbol && symbol.flags & mod.host.backend.sync.SymbolFlags.Alias) symbol = mod.facts.aliased(symbol);
  // `const f = o.f`: what the alias was initialized with.
  const handle = symbol && (symbol.valueDeclaration ?? symbol.declarations[0]);
  const declaration = depth < 4 && handle && !isExternalPath(handle.path) ? handle.resolve() : undefined;
  if (declaration?.kind === k.VariableDeclaration) {
    const variable = declaration as Ast.VariableDeclaration;
    const initializer = variable.initializer && skipOuter(mod, variable.initializer);
    if (initializer && variable.name.kind === k.Identifier && isConstName(mod, variable.name) &&
        (initializer.kind === k.Identifier || initializer.kind === k.PropertyAccessExpression || initializer.kind === k.ElementAccessExpression)) {
      const aliased = calleeTarget(mod, initializer, keys, depth + 1);
      if (aliased) return aliased;
    }
  }
  // `const { later } = R`: the property of what is destructured.
  if (keys === 'typed' && declaration?.kind === k.BindingElement && declaration.parent?.kind === k.ObjectBindingPattern) {
    const element = declaration as Ast.BindingElement;
    const variable = declaration.parent.parent;
    const initializer = variable?.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).initializer;
    const property = nameOfProperty(mod, element.propertyName ?? element.name);
    if (initializer && property !== undefined && !element.dotDotDotToken && element.name && isConstName(mod, element.name)) {
      const from = skipOuter(mod, initializer);
      let held = mod.facts.propertySymbol(typeAt(mod, from), property);
      if (held && held.flags & mod.host.backend.sync.SymbolFlags.Alias) held = mod.facts.aliased(held);
      return { name, text: property, receiver: from, symbol: held };
    }
  }
  return { name, text, receiver, symbol };
}

/** Why a value that lives across renders is not traced, and what to do instead. */
/**
 * `const [items, setItems] = useState(...)` where the setter appends to the list
 * (`setItems((previous) => [...previous, ...more])`): pages kept in state.
 */
export function accumulates(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  const k = mod.kind;
  const declaration = call.parent;
  if (declaration?.kind !== k.VariableDeclaration) return false;
  const pattern = (declaration as Ast.VariableDeclaration).name;
  if (pattern.kind !== k.ArrayBindingPattern) return false;
  const [value, setter] = (pattern as Ast.ArrayBindingPattern).elements;
  if (value?.kind !== k.BindingElement || setter?.kind !== k.BindingElement || !isListValue(mod, value)) return false;
  const name = (setter as Ast.BindingElement).name;
  if (name?.kind !== k.Identifier) return false;
  let found = false;
  const visit = (node: Ast.Node) => {
    if (found) return;
    if (node.kind === k.CallExpression) {
      const update = node as Ast.CallExpression;
      const fn = update.arguments[0] && skipOuter(mod, update.arguments[0]);
      const previous = fn && isFunctionLiteral(mod, fn) ? fn.parameters[0]?.name : undefined;
      if (previous?.kind === k.Identifier && skipOuter(mod, update.expression).kind === k.Identifier &&
          (skipOuter(mod, update.expression) as Ast.Identifier).text === (name as Ast.Identifier).text &&
          same(declarationOf(mod, update.expression), setter)) {
        const spreads = (expression: Ast.Node): boolean => {
          const inner = skipOuter(mod, expression);
          return inner.kind === k.ArrayLiteralExpression && (inner as Ast.ArrayLiteralExpression).elements.some((element) =>
            element.kind === k.SpreadElement && textOf(mod, (element as Ast.SpreadElement).expression) === (previous as Ast.Identifier).text);
        };
        found = returnsOf(mod, fn as FnNode).some(spreads);
      }
    }
    node.forEachChild(visit);
  };
  let scope: Ast.Node = call;
  while (scope.parent && !isFunctionBoundary(mod, scope)) scope = scope.parent;
  visit(scope);
  return found;
}

export function acrossRenders(mod: ModuleAnalysis, what: string): string {
  return `${what} keeps its value across renders, so it may hold data of a query that has changed since (context is followed; state and refs are not). ` +
    'Keep the id instead (in state, a ref or a store) and look the object up in the current data, ' +
    'e.g. todos.find((todo) => todo.id === selectedId), which the compiler can follow';
}

/**
 * What a binding holds. One set from its own value (`rows = [...rows, todo]`, each `return [...list, todo]` of a
 * `reduce`, `a = b.author.todos[0]` beside `b = a`) is read again on the way: that read gives what the round before
 * found, and all of them are resolved again until a round adds nothing. At most once for each place that sets them, so a
 * walk down a tree (`todo = todo.author.todos[0] ?? todo`) selects as many levels as there are assignments, and one in a
 * loop is an error (see `endlessBinding`). The work grows with the number of assignments: following each from each other
 * one tried every order of them.
 */
export function resolveDeclaration(mod: ModuleAnalysis, declaration: Ast.Node): Value {
  const key = keyOf(declaration);
  if (mod.round) return resolveInRound(mod, declaration, key, mod.round);
  const kept = mod.settledBindings.get(key);
  if (kept) return kept;
  const { cycles, heldPartials, anewPartials, resolving } = mod;
  const size = (values: ReadonlyMap<string, Value>) => [...values.values()].reduce((sum, value) =>
    sum + dedupeTargets(value.targets).length + (value.members?.size ?? 0) + (value.lazy?.size ?? 0), 0);
  let known = new Map<string, Value>();
  mod.inRounds = true;
  // Whatever it is asked from (the first assignment itself, say) is resolved in it like any other part of it: so what it
  // holds does not depend on where it is read first. (Not empty: what a round finds is not kept as complete.)
  mod.resolving = new OwedSet(['']);
  try {
    for (let count = 0; ; count++) {
      const round = mod.round = { known, found: new Map<string, Value>(), running: new Set<string>(), sources: new Map() };
      const found = resolveInRound(mod, declaration, key, round);
      // (Set only from itself: nothing is known of it, where it is read too.)
      const value = found === CYCLE ? EMPTY : found;
      const rounds = [...round.sources.values()].reduce((sum, each) => sum + each.count, 0);
      const endless = count >= rounds && size(round.found) > size(known) ? endlessBinding(mod, round) : undefined;
      if (endless && count >= rounds + 2) reportEndless(mod, textOf(mod, endless.name), endless.at);
      else if (endless) {
        known = round.found;
        continue;
      }
      if (count < rounds && size(round.found) > size(known)) {
        known = round.found;
        continue;
      }
      // Complete: kept, and so is what is made of it.
      // (Not where it read a state, or a field written anew, still being worked out.)
      if (mod.heldPartials === heldPartials && mod.anewPartials === anewPartials) {
        mod.settledBindings.set(key, value);
        mod.cycles = cycles;
      }
      return value;
    }
  } finally {
    mod.resolving = resolving;
    mod.round = undefined;
    mod.inRounds = false;
  }
}

function resolveInRound(mod: ModuleAnalysis, declaration: Ast.Node, key: string, round: BindingRound): Value {
  const running = round.running.has(key);
  const found = running ? round.known.get(key) ?? CYCLE : round.found.get(key);
  if (found) {
    if (running) round.sources.set(key, { declaration, count: sourcesOf(mod, declaration) });
    mod.cycles++;
    if (found === CYCLE) mod.unknownYet++;
    return found;
  }
  const { cycles, unknownYet } = mod;
  round.running.add(key);
  let value = declarationValue(mod, declaration);
  round.running.delete(key);
  if (mod.unknownYet !== unknownYet && saysNothingYet(mod, value)) value = CYCLE;
  // (One that read no binding's own value is complete: what it is made of is kept, see `resolve`.)
  if (mod.cycles !== cycles) round.found.set(key, value);
  return value;
}

/**
 * Of the bindings a round still added data to, the first that is set again in a loop or by a function that may run again
 * (`while (todo.author.todos[0]) todo = todo.author.todos[0]`), with where: each time it holds data one level further down.
 */
function endlessBinding(mod: ModuleAnalysis, round: BindingRound): { name: Ast.Node; at: Ast.Node } | undefined {
  const k = mod.kind;
  const targets = (value: Value | undefined) => (value ? dedupeTargets(value.targets).length : 0);
  /** Whether a node is in a loop or a function inside what `declaration` is declared in. */
  const again = (node: Ast.Node, declaration: Ast.Node): boolean => {
    for (let at = node.parent; at && !(at.pos <= declaration.pos && at.end >= declaration.end); at = at.parent) {
      if (isFunctionBoundary(mod, at) || [k.ForStatement, k.ForInStatement, k.ForOfStatement, k.WhileStatement, k.DoStatement].includes(at.kind)) return true;
    }
    // `for (let todo = first; todo; todo = todo.author.todos[0])`
    return declaration.parent?.parent?.kind === k.ForStatement;
  };
  /** `(list, todo) => ...` of a `reduce`: its first parameter is what it returned before. */
  const accumulates = (parameter: Ast.Node): boolean => {
    const fn = parameter.parent!;
    const call = fn.parent?.kind === k.CallExpression ? fn.parent as Ast.CallExpression : undefined;
    return !!call && same((fn as Ast.ArrowFunction).parameters[0], parameter) && same(call.arguments[0], fn) && !!calleeMember(mod, call.expression)?.name?.startsWith('reduce');
  };
  const found: { name: Ast.Node; at: Ast.Node }[] = [];
  for (const [key, { declaration }] of round.sources) {
    if (targets(round.found.get(key)) <= targets(round.known.get(key))) continue;
    const name = (declaration as Ast.VariableDeclaration).name;
    if (name.kind !== k.Identifier) continue;
    const written = writesOf(mod, name).map((write) => (write.kind === 'element' ? write.source : write.kind === 'member' ? write.at : write.node));
    // (The accumulator of a reduce, and a container filled in place: `stack.push(...todo.author.todos)`.)
    const symbol = written.length ? undefined : symbolAt(mod, name);
    const uses = symbol ? symbolReferences(mod, symbol).flatMap((handle) => handle.resolve() ?? []).filter((use) => !same(use, name)) : written;
    const at = declaration.kind === k.Parameter && accumulates(declaration) ? uses[0] : uses.find((use) => again(use, declaration));
    if (at) found.push({ name, at });
  }
  return found.sort((a, b) => a.at.pos - b.at.pos)[0];
}

/** How many places set a binding: its assignments, and for the accumulator of a `reduce` each `return` of the callback. */
function sourcesOf(mod: ModuleAnalysis, declaration: Ast.Node): number {
  const k = mod.kind;
  const writes = writesOf(mod, (declaration as Ast.VariableDeclaration).name).length;
  const fn = declaration.kind === k.Parameter && isFunctionLiteral(mod, declaration.parent!) ? declaration.parent as FnNode : undefined;
  return Math.max(1, writes + (fn && same(fn.parameters[0], declaration) ? returnsOf(mod, fn).length : 0));
}

function declarationValue(mod: ModuleAnalysis, declaration: Ast.Node): Value {
  const k = mod.kind;
  let value: Value;
  let source: Ast.Node | undefined;
  switch (declaration.kind) {
    case k.VariableDeclaration: {
      const variable = declaration as Ast.VariableDeclaration;
      value = resolveVariable(mod, variable);
      source = variable.initializer;
      break;
    }
    case k.BindingElement:
      value = resolveBindingElement(mod, declaration as Ast.BindingElement);
      source = (declaration as Ast.BindingElement).name;
      break;
    case k.Parameter:
      value = resolveParameter(mod, declaration as Ast.ParameterDeclaration);
      source = declaration;
      break;
    default:
      return EMPTY;
  }
  const name = (declaration as Ast.VariableDeclaration).name;
  if ((declaration.kind === k.VariableDeclaration || declaration.kind === k.BindingElement) && source) value = withFills(mod, value, name, source);
  const writes = writesOf(mod, name);
  if (!writes.length) return value;
  // Declared without a value and set once (`let box; box = createBox(rows)`): what is put into what it is set to counts,
  // as for one declared with it.
  if (declaration.kind === k.VariableDeclaration && !source && writes.length === 1 && writes[0]!.kind === 'value') {
    return withFills(mod, withWrites(mod, value, name as Ast.Identifier, writes), name, writes[0]!.node);
  }
  // What the declaration starts out with cannot be traced: neither can the binding. (`null as Todo | null` holds nothing.)
  if (!value.targets.length && !value.param && source && !isNullish(mod, source) && !isEmptyLiteral(mod, source) && carriedAt(mod, source).length) return value;
  return withWrites(mod, value, name as Ast.Identifier, writes);
}

