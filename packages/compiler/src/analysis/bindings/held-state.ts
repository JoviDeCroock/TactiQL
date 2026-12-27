/**
 * Data in state and refs (`useState`, `useRef`): what the setter is given and what the ref is set to, in rounds until
 * nothing is added.
 */
import type { Target, Value } from '../analysis-types.ts';
import { dedupeTargets, lateTargets } from '../analyze-functions.ts';
import { CYCLE, DEPENDENCY_HOOKS } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { framed, OwedSet, type Lazy } from '../../checker/text-reads.ts';
import { changeableAt, type ChangeWalk, namesChanged, refChangedInPlace, rendering, usesOfName } from './state-changes.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isFnNode, isFunctionBoundary, isFunctionLiteral, isWrapper, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { hookName } from '../returns/settled-bindings.ts';
import { isExternalCall } from '../spreads/actions.ts';
import { patternValues, refValues, usedAt } from '../spreads/held-values.ts';
import { typeAt, withoutNullishType } from '../checker-access.ts';
import { shortText } from '../provenance.ts';
import { lateValue, mentions } from './reducers.ts';
import { isEmptyArray, isNullish } from '../contexts/context-readers.ts';
import { resolve } from '../resolution/traced-values.ts';
import { carriedAt } from '../owners/parameter-types.ts';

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

/** Whether a node is the list of dependencies of a React hook (`useEffect(fn, [a, b])`), which React compares and never calls. */
export function isDependencyList(mod: ModuleAnalysis, node: Ast.Node | undefined): boolean {
  const k = mod.kind;
  if (node?.kind !== k.ArrayLiteralExpression) return false;
  let call: Ast.Node = node;
  while (call.parent && isWrapper(mod, call.parent)) call = call.parent;
  const parent = call.parent;
  if (parent?.kind !== k.CallExpression || !same((parent as Ast.CallExpression).arguments[1], call)) return false;
  const hook = hookName(mod, (parent as Ast.CallExpression).expression);
  return !!hook && DEPENDENCY_HOOKS.has(hook) && isExternalCall(mod, parent as Ast.CallExpression);
}

/**
 * The state of a `useState` set and read in one component (`const [selected, setSelected] =
 * useState<Todo | null>(null)`, then `setSelected(todo)`): one more name for the data it is
 * given, like `cond ? a : b`. Every value it gets is seen (`patternValues`): the initial one,
 * what a lazy initializer returns, each call of the setter and what each updater returns
 * (`previous`, the state as it was, adds nothing). Each is null or undefined, an empty list,
 * or data the compiler traces; the setter is only called, never handed on. A read through it is
 * selected whatever its conditions (late): the state may hold an object of an earlier render's
 * result, fetched under that render's conditions. Undefined for anything else, which stays
 * the diagnostic of state that keeps data across renders.
 */
export function heldState(mod: ModuleAnalysis, element: Ast.BindingElement): Value | undefined {
  const k = mod.kind;
  const pattern = element.parent as Ast.ArrayBindingPattern;
  // State is followed in the module that declares it: another file's is never this component's.
  if (element.getSourceFile() !== mod.sourceFile || element.dotDotDotToken || !same(pattern.elements[0], element)) return undefined;
  const initializer = (pattern.parent as Ast.VariableDeclaration).initializer;
  const made = initializer && skipOuter(mod, initializer);
  if (made?.kind !== k.CallExpression || hookName(mod, (made as Ast.CallExpression).expression) !== 'useState' ||
      !isExternalCall(mod, made as Ast.CallExpression)) return undefined;
  const key = keyOf(element);
  const known = mod.heldStates.get(key);
  if (known !== undefined) return known ?? undefined;
  // The state set from what it holds (`setOrder([...order].reverse())`, an updater's `previous`):
  // what it was found to hold so far, while that is worked out. Nothing computed meanwhile is
  // kept, as for any value that depends on itself (see `resolve`).
  const partial = heldSoFar(mod, key);
  if (partial) return partial;
  mod.statesResolving.set(key, CYCLE);
  const back = apart(mod);
  const cycles = mod.cycles;
  let result: Value | undefined;
  // Why it is not followed, for the diagnostic of the state (see `keptMessage`).
  const refuse = (why: string | undefined): undefined => {
    if (why) mod.stateRefusals.set(`state:${pattern.parent.getStart(mod.sourceFile)}`, why);
    return undefined;
  };
  try {
    result = heldStateValue(mod, element, made as Ast.CallExpression, key, refuse);
    return result;
  } finally {
    mod.statesResolving.delete(key);
    back();
    // What was worked out with nothing else in progress is complete (see `resolve`).
    if (mod.cycles === cycles || !mod.statesResolving.size) {
      mod.heldStates.set(key, result ?? null);
      if (result) mod.heldElements.set(key, element);
    }
  }
}

/** What `heldState` finds once nothing else is in progress for the state: the union of its values, or why not. */
function heldStateValue(mod: ModuleAnalysis, element: Ast.BindingElement, made: Ast.CallExpression, key: string, refuse: (why: string | undefined) => undefined): Value | undefined {
  const k = mod.kind;
  const pattern = element.parent as Ast.ArrayBindingPattern;
  const bound = patternValues(mod, element, 0);
  if (!bound) return undefined;
  if (bound.unknown || bound.params.length) return refuse(bound.unknown && mod.keptLost.get(keyOf(bound.unknown)));
  const changed = stateChanged(mod, element);
  if (changed) {
    const name = textOf(mod, element.name!);
    // (With no setter declared: the one it would be.)
    const second = pattern.elements[1];
    const setter = second?.kind === mod.kind.BindingElement ? textOf(mod, second) : `set${name[0]!.toUpperCase()}${name.slice(1)}`;
    const fresh = mod.facts.isList(withoutNullishType(mod, typeAt(mod, element.name!))) ? `[...${name}, todo]` : `{ ...${name}, picked: todo }`;
    return refuse(`"${name}" may be changed in place at ${mod.host.position(changed)} (\`${shortText(mod, changed)}\`), which the compiler does not follow ` +
      `(give ${setter} a new value instead: ${setter}(${fresh}))`);
  }
  // Values that need the state come last, so they see what the others give it.
  const values = [...bound.values].sort((a, b) => Number(mentions(mod, a, element)) - Number(mentions(mod, b, element)));
  const targets: Target[] = [];
  let boxes = false;
  // Given in useState(...) itself, or to the setter (in a call or an update).
  const setter = pattern.elements[1];
  const setterName = setter?.kind === k.BindingElement && (setter as Ast.BindingElement).name?.kind === k.Identifier
    ? ((setter as Ast.BindingElement).name as Ast.Identifier).text : 'useState';
  const lost = (value: Ast.Node): undefined => {
    const inside = value.getStart(mod.sourceFile) >= made.getStart(mod.sourceFile) && value.end <= made.end;
    return refuse(`${usedAt(mod, inside ? 'useState' : setterName, 'given', value)}, which is not data of a query the compiler follows here`);
  };
  for (const value of values) {
    if (isNullish(mod, value) || isEmptyArray(mod, value)) continue;
    const { unknownYet } = mod;
    const found = resolve(mod, value);
    if (found === CYCLE || (mod.unknownYet !== unknownYet && !found.targets.length)) continue;
    // An object the code makes holds what its members hold (`{ step: 2, todo }`), or no data (`{ step: 1 }`, before one is picked).
    const box = !!found.members || !!found.lazy || skipOuter(mod, value).kind === k.ObjectLiteralExpression;
    if (found.why || !(found.targets.length || box)) return lost(value);
    boxes ||= box;
    targets.push(...found.targets);
    if (targets.length) mod.statesResolving.set(key, { targets: lateTargets(dedupeTargets(targets)) });
  }
  if (!targets.length && !boxes) return undefined;
  const held = heldRounds(mod, key, textOf(mod, element.name!), values);
  if (!heldSize(held)) return undefined;
  // Each member of what it is given, once the state is known (`[...held.picked, todo]` reads it).
  if (boxes) {
    mod.statesResolving.set(key, held);
    for (const value of values) {
      const member = lostMember(mod, value);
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
export function lostMember(mod: ModuleAnalysis, value: Ast.Node): Ast.Node | undefined {
  const made = resolve(mod, value);
  if (made === CYCLE) return undefined;
  for (const members of made.members?.values() ?? []) {
    for (const member of members) {
      if (isNullish(mod, member) || isEmptyArray(mod, member)) continue;
      const found = resolve(mod, member);
      if (found === CYCLE || found.targets.length || found.members || found.lazy || found.param) continue;
      if (found.why || carriedAt(mod, member).length) return member;
    }
  }
  return undefined;
}

/**
 * Has a state worked out by itself, whatever it is read from: a binding being resolved that is set from the state, and the
 * state from it (`const next = todo.author.todos[0]` given to `setTodo`), is resolved for the state again. What is found
 * meanwhile is not kept as complete (see `resolve`). Returns what goes back to what was in progress.
 */
export function apart(mod: ModuleAnalysis): () => void {
  const { resolving, round, inRounds } = mod;
  mod.resolving = new OwedSet(['']);
  mod.round = undefined;
  mod.inRounds = false;
  return () => {
    mod.resolving = resolving;
    mod.round = round;
    mod.inRounds = inRounds;
  };
}

/** What a state, a ref or a reducer's state still being worked out was found to hold so far; undefined for any other. */
export function heldSoFar(mod: ModuleAnalysis, key: string): Value | undefined {
  const partial = mod.statesResolving.get(key);
  if (partial) {
    mod.cycles++;
    mod.heldPartials++;
    if (partial === CYCLE) mod.unknownYet++;
  }
  return partial;
}

/**
 * What a state holds once the values set from the state itself (`setPath([...path, todo])`) are followed again until they
 * add nothing. When they add data each time, the state goes one level further down whenever it is set
 * (`setTodo(todo.author.todos[0])`, `{ ...state, todo: state.todo.author.todos[0] }`): an error, as in a loop.
 */
export function heldRounds(mod: ModuleAnalysis, key: string, name: string, values: readonly Ast.Node[]): Value {
  let size = 0;
  for (let round = 0; ; round++) {
    const found: Value[] = [];
    let last: Ast.Node | undefined;
    for (const value of values) {
      const partials = mod.heldPartials;
      found.push(lateValue(mod, resolve(mod, value), HELD_DEPTH));
      if (mod.heldPartials !== partials) last = value;
    }
    const held = mergeHeld(found);
    const grown = heldSize(held);
    // (A state read here while another is worked out is followed again by itself.)
    if (!last || grown <= size || mod.statesResolving.size > 1) return held;
    if (round > values.length + 1) {
      reportEndless(mod, name, last);
      return held;
    }
    size = grown;
    mod.statesResolving.set(key, held);
  }
}

/** Data that goes one level further down each time what is at `at` runs, which no query with a fixed number of levels holds. */
export function reportEndless(mod: ModuleAnalysis, name: string, at: Ast.Node): void {
  const k = mod.kind;
  const outside = [k.ExpressionStatement, k.ReturnStatement, k.VariableDeclaration, k.IfStatement, k.ForStatement, k.ForOfStatement, k.ForInStatement, k.WhileStatement, k.DoStatement, k.Block];
  let statement = at;
  while (statement.parent && !outside.includes(statement.parent.kind) && !isFunctionBoundary(mod, statement.parent)) statement = statement.parent;
  reportAt(mod, 'error', codes.fragmentCycle, at,
    `"${name}" goes one level further down the data each time "${shortText(mod, statement)}" runs, and a query has a fixed number ` +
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
export function heldRef(mod: ModuleAnalysis, variable: Ast.VariableDeclaration): Value | undefined {
  const k = mod.kind;
  if (variable.getSourceFile() !== mod.sourceFile || variable.name.kind !== k.Identifier) return undefined;
  // In a function: a ref of a component or a hook, not a module's.
  let owner: Ast.Node | undefined = variable.parent;
  while (owner && owner.kind !== k.SourceFile && !isFnNode(mod, owner)) owner = owner.parent;
  if (!owner || owner.kind === k.SourceFile) return undefined;
  const key = `ref:${keyOf(variable)}`;
  const known = mod.heldStates.get(key);
  if (known !== undefined) return known ?? undefined;
  const partial = heldSoFar(mod, key);
  if (partial) return partial;
  mod.statesResolving.set(key, CYCLE);
  const back = apart(mod);
  const cycles = mod.cycles;
  let result: Value | undefined;
  const refuse = (why: string | undefined): undefined => {
    if (why) mod.stateRefusals.set(`state:${variable.getStart(mod.sourceFile)}`, why);
    return undefined;
  };
  try {
    result = heldRefValue(mod, variable, key, refuse);
    return result;
  } finally {
    mod.statesResolving.delete(key);
    back();
    if (mod.cycles === cycles || !mod.statesResolving.size) mod.heldStates.set(key, result ?? null);
  }
}

/**
 * Where a state may be changed in place (see `changeFrom`): each use of it, and of an updater's `previous`. Undefined
 * when each only reads it, or nothing it holds can change.
 */
function stateChanged(mod: ModuleAnalysis, element: Ast.BindingElement): Ast.Node | undefined {
  const k = mod.kind;
  if (element.name?.kind !== k.Identifier || !changeableAt(mod, typeAt(mod, element.name))) return undefined;
  const walk: ChangeWalk = { returns: rendering(mod, element), seen: new Map() };
  const changed = namesChanged(mod, element.name, walk, true, 0);
  if (changed) return changed;
  const setter = (element.parent as Ast.ArrayBindingPattern).elements[1];
  if (setter?.kind !== k.BindingElement || (setter as Ast.BindingElement).name?.kind !== k.Identifier) return undefined;
  for (const reference of usesOfName(mod, (setter as Ast.BindingElement).name as Ast.Identifier)) {
    const call = reference.parent;
    const update = call?.kind === k.CallExpression && same((call as Ast.CallExpression).expression, reference) && (call as Ast.CallExpression).arguments[0];
    const fn = update && skipOuter(mod, update);
    const previous = fn && isFunctionLiteral(mod, fn) ? fn.parameters[0] : undefined;
    const found = previous && namesChanged(mod, previous.name, { returns: new Set([...walk.returns, fn as Ast.Node]), seen: walk.seen }, true, 0, true);
    if (found) return found;
  }
  return undefined;
}

/** What `heldRef` finds once nothing else is in progress for the ref: the union of its values, or why not. */
function heldRefValue(mod: ModuleAnalysis, variable: Ast.VariableDeclaration, key: string, refuse: (why: string | undefined) => undefined): Value | undefined {
  const bound = refValues(mod, variable);
  if (!bound) return undefined;
  if (bound.unknown || bound.params.length) return refuse(bound.unknown && mod.keptLost.get(keyOf(bound.unknown)));
  const label = (variable.name as Ast.Identifier).text;
  if (refChangedInPlace(mod, variable)) return undefined;
  const made = skipOuter(mod, variable.initializer!) as Ast.CallExpression;
  const targets: Target[] = [];
  for (const value of bound.values) {
    if (isNullish(mod, value) || isEmptyArray(mod, value)) continue;
    const { unknownYet } = mod;
    const found = resolve(mod, value);
    if (found === CYCLE || (mod.unknownYet !== unknownYet && !found.targets.length)) continue;
    if (!found.targets.length || found.why) {
      const inside = value.getStart(mod.sourceFile) >= made.getStart(mod.sourceFile) && value.end <= made.end;
      return refuse(`${usedAt(mod, inside ? 'useRef' : `${label}.current`, 'given', value)}, which is not data of a query the compiler follows here`);
    }
    targets.push(...found.targets);
    mod.statesResolving.set(key, { targets: lateTargets(dedupeTargets(targets)) });
  }
  return targets.length ? heldRounds(mod, key, `${label}.current`, bound.values) : undefined;
}

