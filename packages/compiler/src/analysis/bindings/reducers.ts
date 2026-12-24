/**
 * `useReducer`: the state a reducer returns, its actions, and the calls that dispatch them.
 */
import type { FnNode, Target, Value } from '../analysis-types.ts';
import { lateTargets, within } from '../analyze-functions.ts';
import { CYCLE, EMPTY } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { framed, type Lazy } from '../../checker/text-reads.ts';
import { HeldState } from './held-state.ts';

/** A `useReducer` the compiler follows (see `heldReducer`). */
interface ReducerUse {
  reducer: FnNode;
  initial: Ast.Node;
  /** What the reducer returns, each way out. */
  returned: readonly Ast.Node[];
  /** What each call of `dispatch` here is given. */
  dispatched: readonly Ast.Node[];
}

export abstract class Reducers extends HeldState {
  /** See `setterNames`. */
  private setters: ReadonlySet<string> | undefined;
  /** The `useReducer` calls of this module by the reducer function each is handed (see `reducerSite`). */
  private reducerCalls: Map<FnNode, Ast.CallExpression[]> | undefined;
  /** What `reducerUse` found for each `useReducer` call, by its key: a string says why it is not followed. */
  private reducerUses = new Map<string, ReducerUse | string>();
  protected abstract callAround(expression: Ast.Node): Ast.CallExpression | Ast.NewExpression | undefined;
  protected abstract resolveBindingElement(element: Ast.BindingElement): Value;

  /**
   * The state of a `const [state, dispatch] = useReducer(reducer, initial)` of a component or a hook, whose reducer is
   * a function of this module handed to this call alone (written in place, or declared here and not exported): one more
   * name for the data it is given, as the state of `heldState` is. What it holds is what `initial` and each value the
   * reducer returns hold (`state`, returned as it was, adds nothing); the reducer's `state` is the state, and its
   * `action` each value `dispatch` is given here (`dispatch({ type: 'pick', todo })`). `dispatch` is only called, never
   * handed on. A read through the state is selected whatever its conditions (late), each member too. Undefined for
   * anything else, which stays the diagnostic of data kept across renders.
   */
  protected heldReducer(element: Ast.BindingElement): Value | undefined {
    const k = this.kind;
    const pattern = element.parent as Ast.ArrayBindingPattern;
    if (element.getSourceFile() !== this.sourceFile || element.dotDotDotToken || !same(pattern.elements[0], element)) return undefined;
    const variable = pattern.parent as Ast.VariableDeclaration;
    const made = variable.initializer && this.skipOuter(variable.initializer);
    if (made?.kind !== k.CallExpression || this.hookName((made as Ast.CallExpression).expression) !== 'useReducer' ||
        !this.isExternalCall(made as Ast.CallExpression)) return undefined;
    const key = `reducer:${keyOf(element)}`;
    const known = this.heldStates.get(key);
    if (known !== undefined) return known ?? undefined;
    // The reducer's own `state` (`{ ...state, picked }`): what the other values give it.
    const partial = this.heldSoFar(key);
    if (partial) return partial;
    this.statesResolving.set(key, CYCLE);
    const back = this.apart();
    const cycles = this.cycles;
    let result: Value | undefined;
    try {
      const use = this.reducerUse(made as Ast.CallExpression);
      if (typeof use === 'string') {
        this.stateRefusals.set(`state:${variable.getStart(this.sourceFile)}`, use);
        return undefined;
      }
      const stateParameter = use.reducer.parameters[0];
      const leaves = use.returned.filter((leaf) => {
        const name = this.skipOuter(leaf);
        return !(name.kind === k.Identifier && stateParameter && same(this.declarationOf(name), stateParameter));
      });
      const value = this.union([use.initial, ...leaves]);
      if (value === CYCLE || (!value.targets.length && !value.members && !value.lazy && !value.why)) return undefined;
      const why = value.why ?? (value.computed?.length || value.param || value.result || value.feed
        ? `${this.usedAt('useReducer', 'given', use.reducer)} as its reducer, whose state the compiler does not follow (a computed key, a function, a feed)` : undefined);
      if (why) {
        this.stateRefusals.set(`state:${variable.getStart(this.sourceFile)}`, why);
        return undefined;
      }
      const { targets } = this.heldRounds(key, this.text(element.name!), [use.initial, ...leaves]);
      result = { ...this.lateValue(value), targets };
    } finally {
      this.statesResolving.delete(key);
      back();
      if (this.cycles === cycles || !this.statesResolving.size) this.heldStates.set(key, result ?? null);
    }
    // Each member of what it is given, once the state is known (a member read of the state, `[...state.seen, todo]`, is then
    // complete): data the compiler cannot trace there is said here, of the state, rather than where it is read.
    if (result && this.heldStates.get(key) === result) {
      const use = this.reducerUse(made as Ast.CallExpression) as ReducerUse;
      const why = this.untracedMember([use.initial, ...use.returned]);
      if (why) {
        this.heldStates.set(key, null);
        this.stateRefusals.set(`state:${variable.getStart(this.sourceFile)}`, why);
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
  private untracedMember(values: readonly Ast.Node[]): string | undefined {
    for (const value of values) {
      const member = this.lostMember(value);
      if (member) {
        return value === values[0]
          ? `${this.usedAt('useReducer', 'given', member)}, which is not data of a query the compiler follows here`
          : `its reducer returns \`${this.foreignText(member)}\` at ${this.host.position(member)}, which is not data of a query the compiler follows here`;
      }
    }
    return undefined;
  }

  /** A value whose targets, and those of each member, are late (see `Target`): it may be one of an earlier render. */
  protected lateValue(value: Value, eager = 0): Value {
    if (value === CYCLE) return value;
    const lazy = new Map<string, Lazy<Value>>();
    if (eager) {
      // Each member as it is now, `eager` levels down.
      const now = (found: Value): Lazy<Value> => { const late = this.lateValue(found, eager - 1); return framed(() => late); };
      for (const [name, nodes] of value.members ?? []) lazy.set(name, now(this.union(nodes)));
      for (const [name, get] of value.lazy ?? []) lazy.set(name, now(get()));
      return { targets: lateTargets(value.targets), ...(lazy.size ? { lazy } : {}) };
    }
    for (const [name, nodes] of value.members ?? []) lazy.set(name, this.settled(() => this.lateValue(this.union(nodes))));
    for (const [name, get] of value.lazy ?? []) lazy.set(name, this.settled(() => this.lateValue(get())));
    return { targets: lateTargets(value.targets), ...(lazy.size ? { lazy } : {}), ...(value.open ? { open: true } : {}), ...(value.page ? { page: true } : {}) };
  }

  /**
   * A member computed when read, kept once it is complete: a read made while it depends on itself (`[...state.seen, todo]`
   * read for `state.seen`) gives what is found so far, and is computed again next time (see `resolve`).
   */
  private settled(get: () => Value): Lazy<Value> {
    let done = false;
    let value: Value = EMPTY;
    return framed(() => {
      if (done) return value;
      const cycles = this.cycles;
      const found = get();
      if (this.cycles === cycles || (!this.resolving.size && !this.statesResolving.size)) {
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
  private reducerUse(made: Ast.CallExpression): ReducerUse | string {
    const key = keyOf(made);
    const known = this.reducerUses.get(key);
    if (known !== undefined) return known;
    const found = this.findReducerUse(made);
    this.reducerUses.set(key, found);
    return found;
  }

  private findReducerUse(made: Ast.CallExpression): ReducerUse | string {
    const k = this.kind;
    const [given, initial, init] = made.arguments;
    if (init) return `${this.usedAt('useReducer', 'given an init function', init)}, whose result the compiler does not follow (compute the first state in place: useReducer(reducer, init(arg)))`;
    const reducer = given && this.reducerFunction(given);
    if (!reducer || !initial) return `${this.usedAt('useReducer', 'given a reducer', given ?? made)} that is not a function of this module the compiler sees`;
    // A reducer declared by name is handed to this call alone: called or handed anywhere else, its `action` is more than what is dispatched here.
    if (!this.isFunctionLiteral(reducer)) {
      const name = (reducer as Ast.FunctionDeclaration).name ?? ((reducer.parent as Ast.VariableDeclaration | undefined)?.name);
      const symbol = name?.kind === k.Identifier ? this.symbolAt(name) : undefined;
      if (!symbol) return `${this.usedAt('useReducer', 'given a reducer', given!)} that is not a function of this module the compiler sees`;
      const statement = reducer.kind === k.FunctionDeclaration ? reducer : reducer.parent?.parent?.parent;
      if ((statement as Ast.FunctionDeclaration | undefined)?.modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) {
        return `its reducer "${this.text(name!)}" is exported, and another module may call it with actions of its own`;
      }
      for (const handle of this.referencesTo(symbol)) {
        const reference = handle.resolve();
        if (!reference || same(reference, name) || this.within(reference, given!)) continue;
        return `its reducer ${this.usedAt(this.text(name!), 'used', this.callAround(reference) ?? reference)} besides this useReducer, where it may be given actions of its own`;
      }
    }
    if (this.reducerSite(reducer) !== made) return `its reducer is handed to more than one useReducer`;
    // The state as the reducer is given it, and what dispatch is given (which may hold a part of it, `{ list: state.list }`),
    // and the state as the component reads it: each use only reads them.
    let changed: Ast.Node | undefined;
    let what = 'the state';
    for (const [index, parameter] of reducer.parameters.slice(0, 2).entries()) {
      if (changed) break;
      changed = parameter.name.kind !== k.Identifier || this.changeable(this.typeAt(parameter.name))
        ? this.namesChanged(parameter.name, { returns: new Set([reducer]), seen: new Map() }, true, 0, index === 0) : undefined;
      if (changed && index) what = 'what dispatch is given';
    }
    if (changed) {
      return `its reducer may change ${what} in place at ${this.host.position(changed)} (\`${this.shortText(changed)}\`), which the compiler does not follow ` +
        '(return a new state instead: { ...state, list: [...state.list, action.todo] })';
    }
    const returned = this.returnedExpressions(reducer);
    if (!returned) return `${this.usedAt('useReducer', 'given a reducer', given!)} whose returns the compiler does not see`;
    // What `dispatch` is given: each call of it here. Handed on (a prop, a hook of the project), it may be given anything.
    const dispatched: Ast.Node[] = [];
    const pattern = made.parent?.kind === k.VariableDeclaration ? (made.parent as Ast.VariableDeclaration).name : undefined;
    const second = pattern?.kind === k.ArrayBindingPattern ? (pattern as Ast.ArrayBindingPattern).elements[1] : undefined;
    const dispatch = second?.kind === k.BindingElement ? (second as Ast.BindingElement).name : undefined;
    const state = pattern?.kind === k.ArrayBindingPattern ? (pattern as Ast.ArrayBindingPattern).elements[0] : undefined;
    const stateName = state?.kind === k.BindingElement ? (state as Ast.BindingElement).name : undefined;
    const changedHere = stateName?.kind === k.Identifier && this.changeable(this.typeAt(stateName))
      ? this.namesChanged(stateName, { returns: this.rendering(made), seen: new Map() }, true, 0) : undefined;
    if (changedHere) {
      return `"${this.text(stateName!)}" may be changed in place at ${this.host.position(changedHere)} (\`${this.shortText(changedHere)}\`), which the compiler ` +
        'does not follow (change it only in its reducer, which returns a new state)';
    }
    if (dispatch && dispatch.kind !== k.Identifier) return `its dispatch is destructured, and the compiler does not follow what it is given`;
    const symbol = dispatch && this.symbolAt(dispatch);
    if (dispatch && !symbol) return `its dispatch is not a name the compiler can follow`;
    for (const handle of symbol ? this.referencesTo(symbol) : []) {
      const reference = handle.resolve();
      if (!reference || same(reference, dispatch)) continue;
      const call = reference.parent;
      if (this.isDependencyList(call)) continue;
      if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, reference)) {
        const use = this.callAround(reference) ?? reference;
        return `${this.usedAt(this.text(dispatch!), 'handed on', use)}, where what it is given is out of sight (hand on a function that calls it instead: (todo) => ${this.text(dispatch!)}({ type: 'pick', todo }))`;
      }
      const [action] = (call as Ast.CallExpression).arguments;
      if (action) dispatched.push(action);
    }
    return { reducer, initial, returned: this.returnedLeaves(returned), dispatched };
  }

  /** The function a `useReducer` is handed as its reducer: one written in place, or a function or a `const` of one declared in this module. */
  protected reducerFunction(given: Ast.Node): FnNode | undefined {
    const k = this.kind;
    const inner = this.skipOuter(given);
    if (this.isFunctionLiteral(inner)) return inner as FnNode;
    if (inner.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(inner);
    if (declaration?.getSourceFile() !== this.sourceFile) return undefined;
    if (declaration.kind === k.FunctionDeclaration && (declaration as Ast.FunctionDeclaration).body) return declaration as FnNode;
    if (declaration.kind !== k.VariableDeclaration || !this.isConstName((declaration as Ast.VariableDeclaration).name)) return undefined;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    const fn = initializer && this.skipOuter(initializer);
    return fn && this.isFunctionLiteral(fn) ? fn as FnNode : undefined;
  }

  /** The one `useReducer` call of this module a function is handed to as its reducer. */
  protected reducerSite(fn: FnNode): Ast.CallExpression | undefined {
    const k = this.kind;
    if (!this.reducerCalls) {
      const calls = new Map<FnNode, Ast.CallExpression[]>();
      const visit = (node: Ast.Node): void => {
        if (node.kind === k.CallExpression && (node as Ast.CallExpression).arguments.length && this.hookName((node as Ast.CallExpression).expression) === 'useReducer') {
          const reducer = this.reducerFunction((node as Ast.CallExpression).arguments[0]!);
          if (reducer) calls.set(reducer, [...(calls.get(reducer) ?? []), node as Ast.CallExpression]);
        }
        node.forEachChild(visit);
      };
      visit(this.sourceFile);
      this.reducerCalls = calls;
    }
    const calls = this.reducerCalls.get(fn);
    return calls?.length === 1 ? calls[0] : undefined;
  }

  /** A parameter of the reducer of a `useReducer` the compiler follows: the state as it was (the first), what `dispatch` is given (the second). */
  protected reducerParameter(fn: FnNode, parameter: Ast.ParameterDeclaration): Value | undefined {
    const k = this.kind;
    if (fn.getSourceFile() !== this.sourceFile) return undefined;
    // (By the syntax first: a function handed to a `useReducer` of this module.)
    const made = this.reducerSite(fn);
    if (!made || !this.isExternalCall(made)) return undefined;
    const use = this.reducerUse(made);
    if (typeof use === 'string') return undefined;
    const pattern = made.parent?.kind === k.VariableDeclaration ? (made.parent as Ast.VariableDeclaration).name : undefined;
    const first = pattern?.kind === k.ArrayBindingPattern ? (pattern as Ast.ArrayBindingPattern).elements[0] : undefined;
    if (first?.kind !== k.BindingElement) return undefined;
    const working = this.statesResolving.has(`reducer:${keyOf(first)}`);
    // A state the compiler does not follow: its reducer's parameters are what they were without it.
    if (!working && !this.heldReducer(first as Ast.BindingElement)) return undefined;
    if (same(fn.parameters[0], parameter)) {
      // Being worked out: what the other values give it.
      if (working) return this.heldSoFar(`reducer:${keyOf(first)}`)!;
      return this.resolveBindingElement(first as Ast.BindingElement);
    }
    if (same(fn.parameters[1], parameter)) return use.dispatched.length ? this.union(use.dispatched) : EMPTY;
    return undefined;
  }

  /** Whether a callee is the `dispatch` of a `useReducer` the compiler follows (see `heldReducer`). */
  protected followedDispatch(callee: Ast.Node): boolean {
    const k = this.kind;
    const name = this.skipOuter(callee);
    if (name.kind !== k.Identifier || !this.setterNames().has((name as Ast.Identifier).text)) return false;
    const dispatch = this.declarationOf(name);
    if (dispatch?.kind !== k.BindingElement || dispatch.getSourceFile() !== this.sourceFile || dispatch.parent.kind !== k.ArrayBindingPattern) return false;
    const pattern = dispatch.parent as Ast.ArrayBindingPattern;
    const state = pattern.elements[0];
    return same(pattern.elements[1], dispatch) && state?.kind === k.BindingElement && pattern.parent.kind === k.VariableDeclaration &&
      !!this.heldReducer(state as Ast.BindingElement);
  }

  /**
   * Whether an expression names the state a pattern element declares (`order` in
   * `[...order].reverse()`), or an updater's `previous` of it.
   */
  protected mentions(node: Ast.Node, element: Ast.BindingElement): boolean {
    const k = this.kind;
    let found = false;
    const visit = (at: Ast.Node): void => {
      if (found) return;
      if (at.kind === k.Identifier) {
        const declaration = this.declarationOf(at);
        found = same(declaration, element) || (declaration?.kind === k.Parameter && this.isFnNode(declaration.parent) &&
          same((declaration.parent as FnNode).parameters[0], declaration) && same(this.updatedState(declaration.parent as FnNode), element));
      } else at.forEachChild(visit);
    };
    visit(node);
    return found;
  }

  /** Whether a callee is the setter of a `useState` the compiler follows (see `heldState`). */
  protected followedSetter(callee: Ast.Node): boolean {
    const k = this.kind;
    const name = this.skipOuter(callee);
    if (name.kind !== k.Identifier || !this.setterNames().has((name as Ast.Identifier).text)) return false;
    const setter = this.declarationOf(name);
    if (setter?.kind !== k.BindingElement || setter.getSourceFile() !== this.sourceFile || setter.parent.kind !== k.ArrayBindingPattern) return false;
    const pattern = setter.parent as Ast.ArrayBindingPattern;
    const state = pattern.elements[0];
    return same(pattern.elements[1], setter) && state?.kind === k.BindingElement && pattern.parent.kind === k.VariableDeclaration &&
      !!this.heldState(state as Ast.BindingElement);
  }

  /**
   * Whether what a call is given goes into a state the compiler follows (`setSelected(todo)`, `dispatch({ todo })`,
   * `useState({ step: 1, todo: todos[0] })`): what is read through the state is selected where it is read, so the call
   * itself reads nothing.
   */
  protected givenToState(call: Ast.Node): boolean {
    const k = this.kind;
    if (call.kind !== k.CallExpression) return false;
    const callee = (call as Ast.CallExpression).expression;
    if (this.followedSetter(callee) || this.followedDispatch(callee)) return true;
    let made = call;
    while (made.parent && this.isWrapper(made.parent)) made = made.parent;
    const pattern = made.parent?.kind === k.VariableDeclaration ? (made.parent as Ast.VariableDeclaration).name : undefined;
    const state = pattern?.kind === k.ArrayBindingPattern ? (pattern as Ast.ArrayBindingPattern).elements[0] : undefined;
    return state?.kind === k.BindingElement && !!(this.heldState(state as Ast.BindingElement) ?? this.heldReducer(state as Ast.BindingElement));
  }

  /** The names the second element of `const [a, b] = call(...)` declares anywhere in this module: what may be a state's setter. */
  protected setterNames(): ReadonlySet<string> {
    if (this.setters) return this.setters;
    const k = this.kind;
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
    visit(this.sourceFile);
    return this.setters = names;
  }

  /**
   * The state whose setter a function is handed to as an update (`setSelected((previous) =>
   * ...)`): the element that declares it, for its first parameter. Undefined otherwise.
   */
  protected updatedState(fn: FnNode): Ast.BindingElement | undefined {
    const k = this.kind;
    let argument: Ast.Node = fn;
    while (argument.parent && this.isWrapper(argument.parent)) argument = argument.parent;
    const call = argument.parent;
    if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], argument)) return undefined;
    const callee = this.skipOuter((call as Ast.CallExpression).expression);
    // (By name first: most calls given a function are not of a setter, and the checker is asked only for those that may be.)
    if (callee.kind !== k.Identifier || !this.setterNames().has((callee as Ast.Identifier).text)) return undefined;
    const setter = this.declarationOf(callee);
    if (setter?.kind !== k.BindingElement || setter.getSourceFile() !== this.sourceFile || setter.parent.kind !== k.ArrayBindingPattern) return undefined;
    const pattern = setter.parent as Ast.ArrayBindingPattern;
    const state = pattern.elements[0];
    if (!same(pattern.elements[1], setter) || state?.kind !== k.BindingElement) return undefined;
    const initializer = pattern.parent.kind === k.VariableDeclaration ? (pattern.parent as Ast.VariableDeclaration).initializer : undefined;
    const made = initializer && this.skipOuter(initializer);
    return made?.kind === k.CallExpression && this.hookName((made as Ast.CallExpression).expression) === 'useState' &&
      this.isExternalCall(made as Ast.CallExpression) ? state as Ast.BindingElement : undefined;
  }
}
