/**
 * Data in state and refs (`useState`, `useRef`): what the setter is given and what the ref is set to, in rounds until
 * nothing is added.
 */
import type { PropertyValues, Target, Value } from '../analysis-types.ts';
import { dedupeTargets, lateTargets } from '../analyze-functions.ts';
import { CYCLE, DEPENDENCY_HOOKS } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { framed, type Lazy } from '../../checker/text-reads.ts';
import { StateChanges, type ChangeWalk } from './state-changes.ts';

/**
 * The bindings resolved together, from the first one asked for: what was found of each in the round before (`known`) and in
 * this one (`found`), those being resolved now, and of those read for their own value how many places set them.
 */
export interface BindingRound {
  known: Map<string, Value>;
  found: Map<string, Value>;
  running: Set<string>;
  sources: Map<string, { declaration: Ast.Node; count: number }>;
}

/** How many members down a reducer's state is followed again to see whether it is complete (`state.panel.todo`). */
const HELD_DEPTH = 3;

/** The values a state is given as one, each member already found (see `lateValue`). */
function mergeHeld(values: readonly Value[]): Value {
  const names = new Set(values.flatMap((value) => [...value.lazy?.keys() ?? []]));
  const lazy = new Map([...names].map((name): [string, Lazy<Value>] => {
    const member = mergeHeld(values.flatMap((value) => value.lazy?.get(name)?.() ?? []));
    return [name, framed(() => member)];
  }));
  return { targets: dedupeTargets(values.flatMap((value) => value.targets)), ...(lazy.size ? { lazy } : {}) };
}

function heldSize(value: Value): number {
  return [...value.lazy?.values() ?? []].reduce((sum, get) => sum + 1 + heldSize(get()), value.targets.length);
}

export abstract class HeldState extends StateChanges {
  /** The bindings set from their own value being resolved now (see `resolveDeclaration`). */
  protected round: BindingRound | undefined;
  /** What `heldState` found for each state, null when it is not followed. */
  protected heldStates = new Map<string, Value | null>();
  /** The states `heldStates` follows, by the same key. */
  protected heldElements = new Map<string, Ast.BindingElement>();
  /** Why what a Map, a ref or state keeps is not followed, by the node `mapValues`, `refValues` or `boundValues` gives as unknown. */
  protected keptLost = new Map<string, string>();

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** What a name a pattern binds holds, where the pattern is one the compiler follows itself: the state of `useState` (`const [render, setRender] = useState(() => renderText)`: what its initializer returns, as React calls a function it is given, or the value; and what each call of the setter here sets, a function being an update React calls); a computed key (`const { [kind]: Widget } = widgets`: what `widgets[kind]` picks). Undefined for any other declaration (in `HeldValues`). */
  protected abstract boundValues(declaration: Ast.Node | undefined, depth: number): PropertyValues | undefined;
  protected abstract refValues(variable: Ast.VariableDeclaration): PropertyValues | undefined;
  /** Where a name is used, for `lostKept`: `"ref" is handed on at a.ts:3:5 (\`keep(ref)\`)` (in `HeldValues`). */
  protected abstract usedAt(name: string, how: string, node: Ast.Node): string;
  /** A value whose targets, and those of each member, are late (see `Target`) (in `Reducers`). */
  protected abstract lateValue(value: Value, eager?: number): Value;
  /** Whether an expression names the state a pattern element declares (`order` in `[...order].reverse()`), or an updater's `previous` of it (in `Reducers`). */
  protected abstract mentions(node: Ast.Node, element: Ast.BindingElement): boolean;

  /** Whether a node is the list of dependencies of a React hook (`useEffect(fn, [a, b])`), which React compares and never calls. */
  protected isDependencyList(node: Ast.Node | undefined): boolean {
    const k = this.kind;
    if (node?.kind !== k.ArrayLiteralExpression) return false;
    let call: Ast.Node = node;
    while (call.parent && this.isWrapper(call.parent)) call = call.parent;
    const parent = call.parent;
    if (parent?.kind !== k.CallExpression || !same((parent as Ast.CallExpression).arguments[1], call)) return false;
    const hook = this.hookName((parent as Ast.CallExpression).expression);
    return !!hook && DEPENDENCY_HOOKS.has(hook) && this.isExternalCall(parent as Ast.CallExpression);
  }

  /**
   * The state of a `useState` set and read in one component (`const [selected, setSelected] =
   * useState<Todo | null>(null)`, then `setSelected(todo)`): one more name for the data it is
   * given, like `cond ? a : b`. Every value it gets is seen (`boundValues`): the initial one,
   * what a lazy initializer returns, each call of the setter and what each updater returns
   * (`previous`, the state as it was, adds nothing). Each is null or undefined, an empty list,
   * or data the compiler traces; the setter is only called, never handed on. A read through it is
   * selected whatever its conditions (late): the state may hold an object of an earlier render's
   * result, fetched under that render's conditions. Undefined for anything else, which stays
   * the diagnostic of state that keeps data across renders.
   */
  protected heldState(element: Ast.BindingElement): Value | undefined {
    const k = this.kind;
    const pattern = element.parent as Ast.ArrayBindingPattern;
    // State is followed in the module that declares it: another file's is never this component's.
    if (element.getSourceFile() !== this.sourceFile || element.dotDotDotToken || !same(pattern.elements[0], element)) return undefined;
    const initializer = (pattern.parent as Ast.VariableDeclaration).initializer;
    const made = initializer && this.skipOuter(initializer);
    if (made?.kind !== k.CallExpression || this.hookName((made as Ast.CallExpression).expression) !== 'useState' ||
        !this.isExternalCall(made as Ast.CallExpression)) return undefined;
    const key = keyOf(element);
    const known = this.heldStates.get(key);
    if (known !== undefined) return known ?? undefined;
    // The state set from what it holds (`setOrder([...order].reverse())`, an updater's `previous`):
    // what it was found to hold so far, while that is worked out. Nothing computed meanwhile is
    // kept, as for any value that depends on itself (see `resolve`).
    const partial = this.heldSoFar(key);
    if (partial) return partial;
    this.statesResolving.set(key, CYCLE);
    const back = this.apart();
    const cycles = this.cycles;
    let result: Value | undefined;
    // Why it is not followed, for the diagnostic of the state (see `keptMessage`).
    const refuse = (why: string | undefined): undefined => {
      if (why) this.stateRefusals.set(`state:${pattern.parent.getStart(this.sourceFile)}`, why);
      return undefined;
    };
    try {
      result = this.heldStateValue(element, made as Ast.CallExpression, key, refuse);
      return result;
    } finally {
      this.statesResolving.delete(key);
      back();
      // What was worked out with nothing else in progress is complete (see `resolve`).
      if (this.cycles === cycles || !this.statesResolving.size) {
        this.heldStates.set(key, result ?? null);
        if (result) this.heldElements.set(key, element);
      }
    }
  }

  /** What `heldState` finds once nothing else is in progress for the state: the union of its values, or why not. */
  private heldStateValue(element: Ast.BindingElement, made: Ast.CallExpression, key: string, refuse: (why: string | undefined) => undefined): Value | undefined {
    const k = this.kind;
    const pattern = element.parent as Ast.ArrayBindingPattern;
    const bound = this.boundValues(element, 0);
    if (!bound) return undefined;
    if (bound.unknown || bound.params.length) return refuse(bound.unknown && this.keptLost.get(keyOf(bound.unknown)));
    const changed = this.stateChanged(element);
    if (changed) {
      const name = this.text(element.name!);
      // (With no setter declared: the one it would be.)
      const second = pattern.elements[1];
      const setter = second?.kind === this.kind.BindingElement ? this.text(second) : `set${name[0]!.toUpperCase()}${name.slice(1)}`;
      const fresh = this.facts.isList(this.withoutNullishType(this.typeAt(element.name!))) ? `[...${name}, todo]` : `{ ...${name}, picked: todo }`;
      return refuse(`"${name}" may be changed in place at ${this.host.position(changed)} (\`${this.shortText(changed)}\`), which the compiler does not follow ` +
        `(give ${setter} a new value instead: ${setter}(${fresh}))`);
    }
    // Values that need the state come last, so they see what the others give it.
    const values = [...bound.values].sort((a, b) => Number(this.mentions(a, element)) - Number(this.mentions(b, element)));
    const targets: Target[] = [];
    let boxes = false;
    // Given in useState(...) itself, or to the setter (in a call or an update).
    const setter = pattern.elements[1];
    const setterName = setter?.kind === k.BindingElement && (setter as Ast.BindingElement).name?.kind === k.Identifier
      ? ((setter as Ast.BindingElement).name as Ast.Identifier).text : 'useState';
    const lost = (value: Ast.Node): undefined => {
      const inside = value.getStart(this.sourceFile) >= made.getStart(this.sourceFile) && value.end <= made.end;
      return refuse(`${this.usedAt(inside ? 'useState' : setterName, 'given', value)}, which is not data of a query the compiler follows here`);
    };
    for (const value of values) {
      if (this.isNullish(value) || this.isEmptyArray(value)) continue;
      const { unknownYet } = this;
      const found = this.resolve(value);
      if (found === CYCLE || (this.unknownYet !== unknownYet && !found.targets.length)) continue;
      // An object the code makes holds what its members hold (`{ step: 2, todo }`), or no data (`{ step: 1 }`, before one is picked).
      const box = !!found.members || !!found.lazy || this.skipOuter(value).kind === k.ObjectLiteralExpression;
      if (found.why || !(found.targets.length || box)) return lost(value);
      boxes ||= box;
      targets.push(...found.targets);
      if (targets.length) this.statesResolving.set(key, { targets: lateTargets(dedupeTargets(targets)) });
    }
    if (!targets.length && !boxes) return undefined;
    const held = this.heldRounds(key, this.text(element.name!), values);
    if (!heldSize(held)) return undefined;
    // Each member of what it is given, once the state is known (`[...held.picked, todo]` reads it).
    if (boxes) {
      this.statesResolving.set(key, held);
      for (const value of values) {
        const member = this.lostMember(value);
        if (member) return lost(member);
      }
    }
    return held;
  }

  /**
   * The member of an object the code makes (`{ picked: JSON.parse(text) as Todo }`) that holds data the compiler cannot
   * trace; undefined when each member is data it follows, plain values or nothing. (A member deeper down is said where it
   * is read.)
   */
  protected lostMember(value: Ast.Node): Ast.Node | undefined {
    const made = this.resolve(value);
    if (made === CYCLE) return undefined;
    for (const members of made.members?.values() ?? []) {
      for (const member of members) {
        if (this.isNullish(member) || this.isEmptyArray(member)) continue;
        const found = this.resolve(member);
        if (found === CYCLE || found.targets.length || found.members || found.lazy || found.param) continue;
        if (found.why || this.carriedAt(member).length) return member;
      }
    }
    return undefined;
  }

  /**
   * Has a state worked out by itself, whatever it is read from: a binding being resolved that is set from the state, and the
   * state from it (`const next = todo.author.todos[0]` given to `setTodo`), is resolved for the state again. What is found
   * meanwhile is not kept as complete (see `resolve`). Returns what goes back to what was in progress.
   */
  protected apart(): () => void {
    const { resolving, round, inRounds } = this;
    this.resolving = new Set(['']);
    this.round = undefined;
    this.inRounds = false;
    return () => {
      this.resolving = resolving;
      this.round = round;
      this.inRounds = inRounds;
    };
  }

  /** What a state, a ref or a reducer's state still being worked out was found to hold so far; undefined for any other. */
  protected heldSoFar(key: string): Value | undefined {
    const partial = this.statesResolving.get(key);
    if (partial) {
      this.cycles++;
      this.heldPartials++;
      if (partial === CYCLE) this.unknownYet++;
    }
    return partial;
  }

  /**
   * What a state holds once the values set from the state itself (`setPath([...path, todo])`) are followed again until they
   * add nothing. When they add data each time, the state goes one level further down whenever it is set
   * (`setTodo(todo.author.todos[0])`, `{ ...state, todo: state.todo.author.todos[0] }`): an error, as in a loop.
   */
  protected heldRounds(key: string, name: string, values: readonly Ast.Node[]): Value {
    let size = 0;
    for (let round = 0; ; round++) {
      const found: Value[] = [];
      let last: Ast.Node | undefined;
      for (const value of values) {
        const partials = this.heldPartials;
        found.push(this.lateValue(this.resolve(value), HELD_DEPTH));
        if (this.heldPartials !== partials) last = value;
      }
      const held = mergeHeld(found);
      const grown = heldSize(held);
      // (A state read here while another is worked out is followed again by itself.)
      if (!last || grown <= size || this.statesResolving.size > 1) return held;
      if (round > values.length + 1) {
        this.reportEndless(name, last);
        return held;
      }
      size = grown;
      this.statesResolving.set(key, held);
    }
  }

  /** Data that goes one level further down each time what is at `at` runs, which no query with a fixed number of levels holds. */
  protected reportEndless(name: string, at: Ast.Node): void {
    const k = this.kind;
    const outside = [k.ExpressionStatement, k.ReturnStatement, k.VariableDeclaration, k.IfStatement, k.ForStatement, k.ForOfStatement, k.ForInStatement, k.WhileStatement, k.DoStatement, k.Block];
    let statement = at;
    while (statement.parent && !outside.includes(statement.parent.kind) && !this.isFunctionBoundary(statement.parent)) statement = statement.parent;
    this.report('error', codes.fragmentCycle, at,
      `"${name}" goes one level further down the data each time "${this.shortText(statement)}" runs, and a query has a fixed number ` +
        'of levels: what is read below the last one would be missing. Read each level the code needs by itself (const next = ' +
        'todo.author?.todos[0]), or start a query for each level in a component that is passed its id.',
      { recipe: 'read-each-level' });
  }

  /**
   * `ref.current` of a `const ref = useRef<Todo | null>(null)` of a component or a hook, set and read there
   * (`ref.current = todo` in a handler, then `ref.current.author.name`): one more name for the data it is given, as
   * the state of `heldState` is. Every value it gets is seen (`refValues`): what it is made with, and each assignment
   * to `ref.current` in this module. The ref is used only as `ref.current`, never handed on (`<input ref={ref} />`,
   * `keep(ref)`), and what it holds is not changed in place (`ref.current.push(todo)`). A read through it is
   * selected whatever its conditions (late): it may hold an object of an earlier render's result. Undefined for anything
   * else, which stays the diagnostic of data kept across renders.
   */
  protected heldRef(variable: Ast.VariableDeclaration): Value | undefined {
    const k = this.kind;
    if (variable.getSourceFile() !== this.sourceFile || variable.name.kind !== k.Identifier) return undefined;
    // In a function: a ref of a component or a hook, not a module's.
    let owner: Ast.Node | undefined = variable.parent;
    while (owner && owner.kind !== k.SourceFile && !this.isFnNode(owner)) owner = owner.parent;
    if (!owner || owner.kind === k.SourceFile) return undefined;
    const key = `ref:${keyOf(variable)}`;
    const known = this.heldStates.get(key);
    if (known !== undefined) return known ?? undefined;
    const partial = this.heldSoFar(key);
    if (partial) return partial;
    this.statesResolving.set(key, CYCLE);
    const back = this.apart();
    const cycles = this.cycles;
    let result: Value | undefined;
    const refuse = (why: string | undefined): undefined => {
      if (why) this.stateRefusals.set(`state:${variable.getStart(this.sourceFile)}`, why);
      return undefined;
    };
    try {
      result = this.heldRefValue(variable, key, refuse);
      return result;
    } finally {
      this.statesResolving.delete(key);
      back();
      if (this.cycles === cycles || !this.statesResolving.size) this.heldStates.set(key, result ?? null);
    }
  }

  /**
   * Where a state may be changed in place (see `changeFrom`): each use of it, and of an updater's `previous`. Undefined
   * when each only reads it, or nothing it holds can change.
   */
  private stateChanged(element: Ast.BindingElement): Ast.Node | undefined {
    const k = this.kind;
    if (element.name?.kind !== k.Identifier || !this.changeable(this.typeAt(element.name))) return undefined;
    const walk: ChangeWalk = { returns: this.rendering(element), seen: new Map() };
    const changed = this.namesChanged(element.name, walk, true, 0);
    if (changed) return changed;
    const setter = (element.parent as Ast.ArrayBindingPattern).elements[1];
    if (setter?.kind !== k.BindingElement || (setter as Ast.BindingElement).name?.kind !== k.Identifier) return undefined;
    for (const reference of this.usesOfName((setter as Ast.BindingElement).name as Ast.Identifier)) {
      const call = reference.parent;
      const update = call?.kind === k.CallExpression && same((call as Ast.CallExpression).expression, reference) && (call as Ast.CallExpression).arguments[0];
      const fn = update && this.skipOuter(update);
      const previous = fn && this.isFunctionLiteral(fn) ? fn.parameters[0] : undefined;
      const found = previous && this.namesChanged(previous.name, { returns: new Set([...walk.returns, fn as Ast.Node]), seen: walk.seen }, true, 0, true);
      if (found) return found;
    }
    return undefined;
  }

  /** What `heldRef` finds once nothing else is in progress for the ref: the union of its values, or why not. */
  private heldRefValue(variable: Ast.VariableDeclaration, key: string, refuse: (why: string | undefined) => undefined): Value | undefined {
    const k = this.kind;
    const bound = this.refValues(variable);
    if (!bound) return undefined;
    if (bound.unknown || bound.params.length) return refuse(bound.unknown && this.keptLost.get(keyOf(bound.unknown)));
    const label = (variable.name as Ast.Identifier).text;
    if (this.refChangedInPlace(variable)) return undefined;
    const made = this.skipOuter(variable.initializer!) as Ast.CallExpression;
    const targets: Target[] = [];
    for (const value of bound.values) {
      if (this.isNullish(value) || this.isEmptyArray(value)) continue;
      const { unknownYet } = this;
      const found = this.resolve(value);
      if (found === CYCLE || (this.unknownYet !== unknownYet && !found.targets.length)) continue;
      if (!found.targets.length || found.why) {
        const inside = value.getStart(this.sourceFile) >= made.getStart(this.sourceFile) && value.end <= made.end;
        return refuse(`${this.usedAt(inside ? 'useRef' : `${label}.current`, 'given', value)}, which is not data of a query the compiler follows here`);
      }
      targets.push(...found.targets);
      this.statesResolving.set(key, { targets: lateTargets(dedupeTargets(targets)) });
    }
    return targets.length ? this.heldRounds(key, `${label}.current`, bound.values) : undefined;
  }
}
