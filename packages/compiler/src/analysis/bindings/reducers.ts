/**
 * `useReducer`: the state a reducer returns, its actions, and the calls that dispatch them.
 */
import type { FnNode, Value } from '../analysis-types.ts';
import { lateTargets } from '../analyze-functions.ts';
import { CYCLE, EMPTY } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { framed, type Lazy } from '../../checker/text-reads.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isFnNode, isFunctionLiteral, isWrapper, skipOuter, textOf } from '../syntax-helpers.ts';
import { hookName } from '../returns/settled-bindings.ts';
import { isExternalCall } from '../spreads/actions.ts';
import { apart, heldRounds, heldSoFar, heldState, isDependencyList, lostMember } from './held-state.ts';
import { declarationOf, symbolAt, symbolReferences, typeAt } from '../checker-access.ts';
import { union } from '../resolution/traced-values.ts';
import { usedAt } from '../spreads/held-values.ts';
import { foreignText } from '../places/storage.ts';
import { outermost } from '../owners/comparators.ts';
import { isWithin } from '../resolution/kept-data.ts';
import { callAround } from '../packages/sinks.ts';
import { changeableAt, namesChanged, rendering } from './state-changes.ts';
import { shortText } from '../provenance.ts';
import { returnedExpressions } from '../spreads/returned-items.ts';
import { returnedLeaves } from '../callbacks/returned-functions.ts';
import { isConstName } from './assignments.ts';
import { resolveBindingElement } from './variables.ts';

/** A `useReducer` the compiler follows (see `heldReducer`). */
export interface ReducerUse {
  reducer: FnNode;
  initial: Ast.Node;
  /** What the reducer returns, each way out. */
  returned: readonly Ast.Node[];
  /** What each call of `dispatch` here is given. */
  dispatched: readonly Ast.Node[];
}

/**
 * The state of a `const [state, dispatch] = useReducer(reducer, initial)` of a component or a hook, whose reducer is
 * a function of this module handed to this call alone (written in place, or declared here and not exported): one more
 * name for the data it is given, as the state of `heldState` is. What it holds is what `initial` and each value the
 * reducer returns hold (`state`, returned as it was, adds nothing); the reducer's `state` is the state, and its
 * `action` each value `dispatch` is given here (`dispatch({ type: 'pick', todo })`). `dispatch` is only called, never
 * handed on. A read through the state is selected whatever its conditions (late), each member too. Undefined for
 * anything else, which stays the diagnostic of data kept across renders.
 */
export function heldReducer(mod: ModuleAnalysis, element: Ast.BindingElement): Value | undefined {
  const k = mod.kind;
  const pattern = element.parent as Ast.ArrayBindingPattern;
  if (element.getSourceFile() !== mod.sourceFile || element.dotDotDotToken || !same(pattern.elements[0], element)) return undefined;
  const variable = pattern.parent as Ast.VariableDeclaration;
  const made = variable.initializer && skipOuter(mod, variable.initializer);
  if (made?.kind !== k.CallExpression || hookName(mod, (made as Ast.CallExpression).expression) !== 'useReducer' ||
      !isExternalCall(mod, made as Ast.CallExpression)) return undefined;
  const key = `reducer:${keyOf(element)}`;
  const known = mod.heldStates.get(key);
  if (known !== undefined) return known ?? undefined;
  // The reducer's own `state` (`{ ...state, picked }`): what the other values give it.
  const partial = heldSoFar(mod, key);
  if (partial) return partial;
  mod.statesResolving.set(key, CYCLE);
  const back = apart(mod);
  const cycles = mod.cycles;
  let result: Value | undefined;
  try {
    const use = reducerUse(mod, made as Ast.CallExpression);
    if (typeof use === 'string') {
      mod.stateRefusals.set(`state:${variable.getStart(mod.sourceFile)}`, use);
      return undefined;
    }
    const stateParameter = use.reducer.parameters[0];
    const leaves = use.returned.filter((leaf) => {
      const name = skipOuter(mod, leaf);
      return !(name.kind === k.Identifier && stateParameter && same(declarationOf(mod, name), stateParameter));
    });
    const value = union(mod, [use.initial, ...leaves]);
    if (value === CYCLE || (!value.targets.length && !value.members && !value.lazy && !value.why)) return undefined;
    const why = value.why ?? (value.computed?.length || value.param || value.result || value.feed
      ? `${usedAt(mod, 'useReducer', 'given', use.reducer)} as its reducer, whose state the compiler does not follow (a computed key, a function, a feed)` : undefined);
    if (why) {
      mod.stateRefusals.set(`state:${variable.getStart(mod.sourceFile)}`, why);
      return undefined;
    }
    const { targets } = heldRounds(mod, key, textOf(mod, element.name!), [use.initial, ...leaves]);
    result = { ...lateValue(mod, value), targets };
  } finally {
    mod.statesResolving.delete(key);
    back();
    if (mod.cycles === cycles || !mod.statesResolving.size) mod.heldStates.set(key, result ?? null);
  }
  // Each member of what it is given, once the state is known (a member read of the state, `[...state.seen, todo]`, is then
  // complete): data the compiler cannot trace there is said here, of the state, rather than where it is read.
  if (result && mod.heldStates.get(key) === result) {
    const use = reducerUse(mod, made as Ast.CallExpression) as ReducerUse;
    const why = untracedMember(mod, [use.initial, ...use.returned]);
    if (why) {
      mod.heldStates.set(key, null);
      mod.stateRefusals.set(`state:${variable.getStart(mod.sourceFile)}`, why);
      return undefined;
    }
  }
  return result;
}

/**
 * Where the first state or a value the reducer returns puts data the compiler cannot trace into a member (`{ picked:
 * JSON.parse(text) as Todo }`), said like a state's (see `heldStateValue`); undefined when each member is data it
 * follows, plain values or nothing. (A member deeper down is said where it is read.)
 */
function untracedMember(mod: ModuleAnalysis, values: readonly Ast.Node[]): string | undefined {
  for (const value of values) {
    const member = lostMember(mod, value);
    if (member) {
      return value === values[0]
        ? `${usedAt(mod, 'useReducer', 'given', member)}, which is not data of a query the compiler follows here`
        : `its reducer returns \`${foreignText(mod, member)}\` at ${mod.host.position(member)}, which is not data of a query the compiler follows here`;
    }
  }
  return undefined;
}

/** A value whose targets, and those of each member, are late (see `Target`): it may be one of an earlier render. */
export function lateValue(mod: ModuleAnalysis, value: Value, eager = 0): Value {
  if (value === CYCLE) return value;
  const lazy = new Map<string, Lazy<Value>>();
  if (eager) {
    // Each member as it is now, `eager` levels down.
    const now = (found: Value): Lazy<Value> => { const late = lateValue(mod, found, eager - 1); return framed(() => late); };
    for (const [name, nodes] of value.members ?? []) lazy.set(name, now(union(mod, nodes)));
    for (const [name, get] of value.lazy ?? []) lazy.set(name, now(get()));
    return { targets: lateTargets(value.targets), ...(lazy.size ? { lazy } : {}) };
  }
  for (const [name, nodes] of value.members ?? []) lazy.set(name, settled(mod, () => lateValue(mod, union(mod, nodes))));
  for (const [name, get] of value.lazy ?? []) lazy.set(name, settled(mod, () => lateValue(mod, get())));
  return { targets: lateTargets(value.targets), ...(lazy.size ? { lazy } : {}), ...(value.open ? { open: true } : {}), ...(value.page ? { page: true } : {}) };
}

/**
 * A member computed when read, kept once it is complete: a read made while it depends on itself (`[...state.seen, todo]`
 * read for `state.seen`) gives what is found so far, and is computed again next time (see `resolve`).
 */
function settled(mod: ModuleAnalysis, get: () => Value): Lazy<Value> {
  let done = false;
  let value: Value = EMPTY;
  return framed(() => {
    if (done) return value;
    const cycles = mod.cycles;
    const found = get();
    if (mod.cycles === cycles || (!mod.resolving.size && !mod.statesResolving.size)) {
      done = true;
      value = found;
    }
    return found;
  });
}

/**
 * The reducer, the first state, what the reducer returns and what `dispatch` is given, of a `useReducer` call the
 * compiler follows (see `heldReducer`), or why it does not.
 */
function reducerUse(mod: ModuleAnalysis, made: Ast.CallExpression): ReducerUse | string {
  const key = keyOf(made);
  const known = mod.reducerUses.get(key);
  if (known !== undefined) return known;
  const found = findReducerUse(mod, made);
  mod.reducerUses.set(key, found);
  return found;
}

function findReducerUse(mod: ModuleAnalysis, made: Ast.CallExpression): ReducerUse | string {
  const k = mod.kind;
  const [given, initial, init] = made.arguments;
  if (init) return `${usedAt(mod, 'useReducer', 'given an init function', init)}, whose result the compiler does not follow (compute the first state in place: useReducer(reducer, init(arg)))`;
  const reducer = given && reducerFunction(mod, given);
  if (!reducer || !initial) return `${usedAt(mod, 'useReducer', 'given a reducer', given ?? made)} that is not a function of this module the compiler sees`;
  // A reducer with a name (`function reducer`, `const reducer = (state, action) => ...`) is handed to this call alone:
  // called or handed anywhere else, its `action` is more than what is dispatched here.
  if (!isWithin(mod, reducer, given!)) {
    const declaration = reducer.kind === k.FunctionDeclaration ? reducer : outermost(mod, reducer).parent;
    const name = (declaration as Ast.FunctionDeclaration | undefined)?.name;
    const symbol = name?.kind === k.Identifier ? symbolAt(mod, name) : undefined;
    if (!symbol) return `${usedAt(mod, 'useReducer', 'given a reducer', given!)} that is not a function of this module the compiler sees`;
    const statement = reducer.kind === k.FunctionDeclaration ? reducer : declaration?.parent?.parent;
    if ((statement as Ast.FunctionDeclaration | undefined)?.modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) {
      return `its reducer "${textOf(mod, name!)}" is exported, and another module may call it with actions of its own`;
    }
    for (const handle of symbolReferences(mod, symbol)) {
      const reference = handle.resolve();
      if (!reference || same(reference, name) || isWithin(mod, reference, given!)) continue;
      return `its reducer ${usedAt(mod, textOf(mod, name!), 'used', callAround(mod, reference) ?? reference)} besides this useReducer, where it may be given actions of its own`;
    }
  }
  if (reducerSite(mod, reducer) !== made) return `its reducer is handed to more than one useReducer`;
  // The state as the reducer is given it, and what dispatch is given (which may hold a part of it, `{ list: state.list }`),
  // and the state as the component reads it: each use only reads them.
  let changed: Ast.Node | undefined;
  let what = 'the state';
  for (const [index, parameter] of reducer.parameters.slice(0, 2).entries()) {
    if (changed) break;
    changed = parameter.name.kind !== k.Identifier || changeableAt(mod, typeAt(mod, parameter.name))
      ? namesChanged(mod, parameter.name, { returns: new Set([reducer]), seen: new Map() }, true, 0, index === 0) : undefined;
    if (changed && index) what = 'what dispatch is given';
  }
  if (changed) {
    return `its reducer may change ${what} in place at ${mod.host.position(changed)} (\`${shortText(mod, changed)}\`), which the compiler does not follow ` +
      '(return a new state instead: { ...state, list: [...state.list, action.todo] })';
  }
  const returned = returnedExpressions(mod, reducer);
  if (!returned) return `${usedAt(mod, 'useReducer', 'given a reducer', given!)} whose returns the compiler does not see`;
  // What `dispatch` is given: each call of it here. Handed on (a prop, a hook of the project), it may be given anything.
  const dispatched: Ast.Node[] = [];
  const pattern = made.parent?.kind === k.VariableDeclaration ? (made.parent as Ast.VariableDeclaration).name : undefined;
  const second = pattern?.kind === k.ArrayBindingPattern ? (pattern as Ast.ArrayBindingPattern).elements[1] : undefined;
  const dispatch = second?.kind === k.BindingElement ? (second as Ast.BindingElement).name : undefined;
  const state = pattern?.kind === k.ArrayBindingPattern ? (pattern as Ast.ArrayBindingPattern).elements[0] : undefined;
  const stateName = state?.kind === k.BindingElement ? (state as Ast.BindingElement).name : undefined;
  const changedHere = stateName?.kind === k.Identifier && changeableAt(mod, typeAt(mod, stateName))
    ? namesChanged(mod, stateName, { returns: rendering(mod, made), seen: new Map() }, true, 0) : undefined;
  if (changedHere) {
    return `"${textOf(mod, stateName!)}" may be changed in place at ${mod.host.position(changedHere)} (\`${shortText(mod, changedHere)}\`), which the compiler ` +
      'does not follow (change it only in its reducer, which returns a new state)';
  }
  if (dispatch && dispatch.kind !== k.Identifier) return `its dispatch is destructured, and the compiler does not follow what it is given`;
  const symbol = dispatch && symbolAt(mod, dispatch);
  if (dispatch && !symbol) return `its dispatch is not a name the compiler can follow`;
  for (const handle of symbol ? symbolReferences(mod, symbol) : []) {
    const reference = handle.resolve();
    if (!reference || same(reference, dispatch)) continue;
    const call = reference.parent;
    if (isDependencyList(mod, call)) continue;
    if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, reference)) {
      const use = callAround(mod, reference) ?? reference;
      return `${usedAt(mod, textOf(mod, dispatch!), 'handed on', use)}, where what it is given is out of sight (hand on a function that calls it instead: (todo) => ${textOf(mod, dispatch!)}({ type: 'pick', todo }))`;
    }
    const [action] = (call as Ast.CallExpression).arguments;
    if (action) dispatched.push(action);
  }
  return { reducer, initial, returned: returnedLeaves(mod, returned), dispatched };
}

/** The function a `useReducer` is handed as its reducer: one written in place, or a function or a `const` of one declared in this module. */
export function reducerFunction(mod: ModuleAnalysis, given: Ast.Node): FnNode | undefined {
  const k = mod.kind;
  const inner = skipOuter(mod, given);
  if (isFunctionLiteral(mod, inner)) return inner as FnNode;
  if (inner.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, inner);
  if (declaration?.getSourceFile() !== mod.sourceFile) return undefined;
  if (declaration.kind === k.FunctionDeclaration && (declaration as Ast.FunctionDeclaration).body) return declaration as FnNode;
  if (declaration.kind !== k.VariableDeclaration || !isConstName(mod, (declaration as Ast.VariableDeclaration).name)) return undefined;
  const initializer = (declaration as Ast.VariableDeclaration).initializer;
  const fn = initializer && skipOuter(mod, initializer);
  return fn && isFunctionLiteral(mod, fn) ? fn as FnNode : undefined;
}

/** The one `useReducer` call of this module a function is handed to as its reducer. */
export function reducerSite(mod: ModuleAnalysis, fn: FnNode): Ast.CallExpression | undefined {
  const k = mod.kind;
  if (!mod.reducerCalls) {
    const calls = new Map<FnNode, Ast.CallExpression[]>();
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.CallExpression && (node as Ast.CallExpression).arguments.length && hookName(mod, (node as Ast.CallExpression).expression) === 'useReducer') {
        const reducer = reducerFunction(mod, (node as Ast.CallExpression).arguments[0]!);
        if (reducer) calls.set(reducer, [...(calls.get(reducer) ?? []), node as Ast.CallExpression]);
      }
      node.forEachChild(visit);
    };
    visit(mod.sourceFile);
    mod.reducerCalls = calls;
  }
  const calls = mod.reducerCalls.get(fn);
  return calls?.length === 1 ? calls[0] : undefined;
}

/** A parameter of the reducer of a `useReducer` the compiler follows: the state as it was (the first), what `dispatch` is given (the second). */
export function reducerParameter(mod: ModuleAnalysis, fn: FnNode, parameter: Ast.ParameterDeclaration): Value | undefined {
  const k = mod.kind;
  if (fn.getSourceFile() !== mod.sourceFile) return undefined;
  // (By the syntax first: a function handed to a `useReducer` of this module.)
  const made = reducerSite(mod, fn);
  if (!made || !isExternalCall(mod, made)) return undefined;
  const use = reducerUse(mod, made);
  if (typeof use === 'string') return undefined;
  const pattern = made.parent?.kind === k.VariableDeclaration ? (made.parent as Ast.VariableDeclaration).name : undefined;
  const first = pattern?.kind === k.ArrayBindingPattern ? (pattern as Ast.ArrayBindingPattern).elements[0] : undefined;
  if (first?.kind !== k.BindingElement) return undefined;
  const working = mod.statesResolving.has(`reducer:${keyOf(first)}`);
  // A state the compiler does not follow: its reducer's parameters are what they were without it.
  if (!working && !heldReducer(mod, first as Ast.BindingElement)) return undefined;
  if (same(fn.parameters[0], parameter)) {
    // Being worked out: what the other values give it.
    if (working) return heldSoFar(mod, `reducer:${keyOf(first)}`)!;
    return resolveBindingElement(mod, first as Ast.BindingElement);
  }
  if (same(fn.parameters[1], parameter)) return use.dispatched.length ? union(mod, use.dispatched) : EMPTY;
  return undefined;
}

/** Whether a callee is the `dispatch` of a `useReducer` the compiler follows (see `heldReducer`). */
function followedDispatch(mod: ModuleAnalysis, callee: Ast.Node): boolean {
  const k = mod.kind;
  const name = skipOuter(mod, callee);
  if (name.kind !== k.Identifier || !setterNames(mod).has((name as Ast.Identifier).text)) return false;
  const dispatch = declarationOf(mod, name);
  if (dispatch?.kind !== k.BindingElement || dispatch.getSourceFile() !== mod.sourceFile || dispatch.parent.kind !== k.ArrayBindingPattern) return false;
  const pattern = dispatch.parent as Ast.ArrayBindingPattern;
  const state = pattern.elements[0];
  return same(pattern.elements[1], dispatch) && state?.kind === k.BindingElement && pattern.parent.kind === k.VariableDeclaration &&
    !!heldReducer(mod, state as Ast.BindingElement);
}

/**
 * Whether an expression names the state a pattern element declares (`order` in
 * `[...order].reverse()`), or an updater's `previous` of it.
 */
export function mentions(mod: ModuleAnalysis, node: Ast.Node, element: Ast.BindingElement): boolean {
  const k = mod.kind;
  let found = false;
  const visit = (at: Ast.Node): void => {
    if (found) return;
    if (at.kind === k.Identifier) {
      const declaration = declarationOf(mod, at);
      found = same(declaration, element) || (declaration?.kind === k.Parameter && isFnNode(mod, declaration.parent) &&
        same((declaration.parent as FnNode).parameters[0], declaration) && same(updatedState(mod, declaration.parent as FnNode), element));
    } else at.forEachChild(visit);
  };
  visit(node);
  return found;
}

/** Whether a callee is the setter of a `useState` the compiler follows (see `heldState`). */
function followedSetter(mod: ModuleAnalysis, callee: Ast.Node): boolean {
  const k = mod.kind;
  const name = skipOuter(mod, callee);
  if (name.kind !== k.Identifier || !setterNames(mod).has((name as Ast.Identifier).text)) return false;
  const setter = declarationOf(mod, name);
  if (setter?.kind !== k.BindingElement || setter.getSourceFile() !== mod.sourceFile || setter.parent.kind !== k.ArrayBindingPattern) return false;
  const pattern = setter.parent as Ast.ArrayBindingPattern;
  const state = pattern.elements[0];
  return same(pattern.elements[1], setter) && state?.kind === k.BindingElement && pattern.parent.kind === k.VariableDeclaration &&
    !!heldState(mod, state as Ast.BindingElement);
}

/**
 * Whether what a call is given goes into a state the compiler follows (`setSelected(todo)`, `dispatch({ todo })`,
 * `useState({ step: 1, todo: todos[0] })`): what is read through the state is selected where it is read, so the call
 * itself reads nothing.
 */
export function givenToState(mod: ModuleAnalysis, call: Ast.Node): boolean {
  const k = mod.kind;
  if (call.kind !== k.CallExpression) return false;
  const callee = (call as Ast.CallExpression).expression;
  if (followedSetter(mod, callee) || followedDispatch(mod, callee)) return true;
  let made = call;
  while (made.parent && isWrapper(mod, made.parent)) made = made.parent;
  const pattern = made.parent?.kind === k.VariableDeclaration ? (made.parent as Ast.VariableDeclaration).name : undefined;
  const state = pattern?.kind === k.ArrayBindingPattern ? (pattern as Ast.ArrayBindingPattern).elements[0] : undefined;
  return state?.kind === k.BindingElement && !!(heldState(mod, state as Ast.BindingElement) ?? heldReducer(mod, state as Ast.BindingElement));
}

/** The names the second element of `const [a, b] = call(...)` declares anywhere in this module: what may be a state's setter. */
export function setterNames(mod: ModuleAnalysis): ReadonlySet<string> {
  if (mod.setters) return mod.setters;
  const k = mod.kind;
  const names = new Set<string>();
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.VariableDeclaration) {
      const name = (node as Ast.VariableDeclaration).name;
      const second = name.kind === k.ArrayBindingPattern ? (name as Ast.ArrayBindingPattern).elements[1] : undefined;
      if (second?.kind === k.BindingElement && (second as Ast.BindingElement).name?.kind === k.Identifier) {
        names.add(((second as Ast.BindingElement).name as Ast.Identifier).text);
      }
    }
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
  return mod.setters = names;
}

/**
 * The state whose setter a function is handed to as an update (`setSelected((previous) =>
 * ...)`): the element that declares it, for its first parameter. Undefined otherwise.
 */
export function updatedState(mod: ModuleAnalysis, fn: FnNode): Ast.BindingElement | undefined {
  const k = mod.kind;
  let argument: Ast.Node = fn;
  while (argument.parent && isWrapper(mod, argument.parent)) argument = argument.parent;
  const call = argument.parent;
  if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], argument)) return undefined;
  const callee = skipOuter(mod, (call as Ast.CallExpression).expression);
  // (By name first: most calls given a function are not of a setter, and the checker is asked only for those that may be.)
  if (callee.kind !== k.Identifier || !setterNames(mod).has((callee as Ast.Identifier).text)) return undefined;
  const setter = declarationOf(mod, callee);
  if (setter?.kind !== k.BindingElement || setter.getSourceFile() !== mod.sourceFile || setter.parent.kind !== k.ArrayBindingPattern) return undefined;
  const pattern = setter.parent as Ast.ArrayBindingPattern;
  const state = pattern.elements[0];
  if (!same(pattern.elements[1], setter) || state?.kind !== k.BindingElement) return undefined;
  const initializer = pattern.parent.kind === k.VariableDeclaration ? (pattern.parent as Ast.VariableDeclaration).initializer : undefined;
  const made = initializer && skipOuter(mod, initializer);
  return made?.kind === k.CallExpression && hookName(mod, (made as Ast.CallExpression).expression) === 'useState' &&
    isExternalCall(mod, made as Ast.CallExpression) ? state as Ast.BindingElement : undefined;
}

