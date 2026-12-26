/**
 * Lists, Maps and records filled after they are made: which statements and calls put data in (`fillsOf`), in this
 * module or another.
 */
import type { CallLike, FnNode, Value } from '../analysis-types.ts';
import { lazyValue } from '../analyze-functions.ts';
import { CYCLE, EMPTY } from '../analyze-tables.ts';
import { type Lazy } from '../../checker/text-reads.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isFnNode, isWrapper, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { elementOfContainer, fillAdvice, filledElsewhere, handedTo, helperFills, holdsContainers, isContainer, isContainerType, isEmptyContainer, isRecordType, putsOf, skipOuterUp, syntacticPuts, takenOut } from './container-puts.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { isEmptyLiteral, mergeLost, resolve, union } from '../resolution/traced-values.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { nameNodeOf, primitiveOnly, signatureOf, symbolReferences, typeAt, withoutNullishType } from '../checker-access.ts';
import { shortText } from '../provenance.ts';
import { lineOf } from '../resolution/lost-reads.ts';
import { memoValue, typeMentions } from '../packages/row-types.ts';
import { packageCode } from '../spreads/returned-items.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { heldTypenames } from '../resolution/loose-values.ts';
import { storageHint } from '../packages/selected-types.ts';
import { hookName } from '../returns/settled-bindings.ts';
import { isExternalCall } from '../spreads/actions.ts';
import { isAssignment, isConstName, keepsWhatIsSet } from './assignments.ts';
import { givesBack, keeperOf, seedOf, usesOfList } from './kept-again.ts';
import { isDependencyList } from './held-state.ts';
import { mayBeKey } from '../places/passed-arguments.ts';
import { calleeBodies, implementationOf } from '../fragment-arguments.ts';
import { valueCallees } from '../callbacks/function-values.ts';
import { outermost } from '../owners/comparators.ts';
import { valuesPut, writtenAt } from '../written-places.ts';
import { fillNames } from './fill-names.ts';

/**
 * A list, `Map` or `Set` the code makes (`const byId = new Map()`) with what is put into
 * it afterwards: `push`, `unshift`, `splice`, `set` and `add` on the binding add what
 * they are given to what reads of it select on. Only while the binding is not handed
 * to project code or kept somewhere else, which could put more in: then it cannot be
 * traced, and the error says where it goes.
 */
export function withFills(mod: ModuleAnalysis, value: Value, name: Ast.Node, initializer: Ast.Node): Value {
  const k = mod.kind;
  if (name.kind !== k.Identifier) return value;
  const label = (name as Ast.Identifier).text;
  const inner = skipOuter(mod, initializer);
  // `const acc = { open: [], done: [] }`: each list in it is filled through `acc.open`.
  if (inner.kind === k.ObjectLiteralExpression && (inner as Ast.ObjectLiteralExpression).properties.length && (value.members || value.lazy)) {
    let members: Map<string, readonly Ast.Node[]> | undefined;
    let lazy: Map<string, Lazy<Value>> | undefined;
    for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
      if (property.kind !== k.PropertyAssignment || !isContainer(mod, (property as Ast.PropertyAssignment).initializer)) continue;
      const member = nameOfProperty(mod, property.name!);
      if (!member) continue;
      const fills = fillsOf(mod, name as Ast.Identifier, `${label}.${member}`, member);
      if (!fills?.length) continue;
      if (typeof fills === 'string') return { targets: EMPTY.targets, why: fills };
      // (`{ open: [], ...given }`: what a spread after it may have put there is worked out when read.)
      const given = value.lazy?.get(member);
      if (given) {
        const either: Map<string, Lazy<Value>> = lazy ??= new Map(value.lazy);
        either.set(member, lazyValue(() => mergeLost(mod, [given(), union(mod, fills)])));
        continue;
      }
      const filled: Map<string, readonly Ast.Node[]> = members ??= new Map(value.members);
      filled.set(member, [...(filled.get(member) ?? []), ...fills]);
    }
    return members || lazy ? { ...value, members: members ?? value.members, lazy: lazy ?? value.lazy } : value;
  }
  // `const box = createBox(rows)`, `const fuse = new Fuse(rows)`: a package's object made of the data, filled through its
  // methods that take what it holds (`box.add(row)`, `fuse.setCollection(rows)`).
  const typedBy = packageContainer(mod, initializer, name);
  if (typedBy) {
    // (Made of rows that are not followed into it, `new Imported(rows)` where the class is not found: as it is, said. Not
    // options beside no rows, `new MiniSearch<Todo>({ fields: ['text'] })`, at a position that takes none of what it holds.)
    const args = (makingCall(mod, initializer) as Ast.CallExpression).arguments ?? [];
    const { TypeFlags } = mod.host.backend.sync;
    if (!value.targets.length && args.some((arg) => {
      const expected = mod.checker.getContextualType(arg as Ast.Expression);
      if (expected && !(expected.flags & (TypeFlags.Any | TypeFlags.Unknown)) && takesIn(mod, expected, typedBy, true, 0) === 'none') return false;
      const given = resolve(mod, arg);
      return given === CYCLE || given.targets.length > 0 || !!given.why || !!given.members || !!given.lazy || !!given.param;
    })) return value;
    const outer = mod.fillMadeBy;
    mod.fillMadeBy = initializer;
    const own = fillsOf(mod, name as Ast.Identifier, label, undefined, false, typedBy);
    mod.fillMadeBy = outer;
    if (typeof own === 'string') return { targets: EMPTY.targets, why: own };
    const shared = sharedFills(mod, args, name, label);
    if (typeof shared === 'string') return { targets: EMPTY.targets, why: shared };
    const fills = [...own ?? [], ...shared];
    if (!fills.length) return value;
    return mergeLost(mod, [value, union(mod, fills)]);
  }
  if (!isContainer(mod, initializer) && !filledHere(mod, name as Ast.Identifier)) return value;
  // Typed to hold schema data and holding none where it is made: what is put in elsewhere is why it cannot be read.
  const fills = fillsOf(mod, name as Ast.Identifier, label) ??
    (isEmptyContainer(mod, inner) && !value.targets.length && !value.why && carriedAt(mod, name).length ? fillsOf(mod, name as Ast.Identifier, label, undefined, true) : undefined);
  if (!fills?.length) {
    // `const all = [...connection.edges]; all.push(cached)` in a generic function: also what nothing follows to its caller.
    const other = value.param && fills ? syntacticPuts(mod, name as Ast.Identifier, undefined).find((node) => !primitiveOnly(mod, node)) : undefined;
    return other ? { targets: EMPTY.targets, why: `"${label}" also holds "${shortText(mod, other)}" (line ${lineOf(mod, other)}), a value the compiler cannot follow` } : value;
  }
  if (typeof fills === 'string') return { targets: EMPTY.targets, why: fills };
  const put = union(mod, fills);
  // `for (const edge of connection.edges) nodes.push(edge.node)` in a generic function: a list of what its caller passes.
  if (put.param && isEmptyLiteral(mod, inner)) return put;
  // (`{}` has no members of its own: what it holds is what is put in.)
  const merged = mergeLost(mod, [isEmptyLiteral(mod, inner) ? EMPTY : value, put]);
  // What is put in is read out of the container itself (`m.set(key, [...(m.get(key) ?? []), todo])`): the other fills say what it holds.
  if (!merged.targets.length && !merged.why && !merged.members && !merged.lazy && fills.some((node) => resolve(mod, node) === CYCLE)) return CYCLE;
  // A list of objects the code makes (`rows.push({ todo })`): each item has their members.
  return (put.members || put.lazy) && mod.facts.isArray(withoutNullishType(mod, typeAt(mod, name)))
    ? { ...merged, page: true } : merged;
}

/**
 * A binding of a list, Map, Set or record the code gets some other way than by writing it out (`todos.filter(...)`,
 * `copyOf(todos)`, `useMemo(() => [...todos], [todos])`), typed so that it can be filled, where the module puts something
 * into one of its name. (What else may read it, `putElsewhere` in package-forms.ts says.)
 */
function filledHere(mod: ModuleAnalysis, name: Ast.Identifier): boolean {
  const key = name.text + '\0';
  let search = mod.fillSearches.get(key);
  if (!search) mod.fillSearches.set(key, search = fillSearch(mod, name.text, undefined));
  if (search !== 'none' && syntacticPuts(mod, name, undefined).length > 0) return isFillableType(mod, typeAt(mod, name));
  return handedTo(mod, name.text).length > 0 && isFillableType(mod, typeAt(mod, name)) && filledElsewhere(mod, name.text, undefined);
}

/** A type its values can be put into: `isContainerType`, not a readonly one. */
export function isFillableType(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const base = withoutNullishType(mod, type);
  return isContainerType(mod, base) && !/^Readonly/.test(base.getSymbol()?.name ?? '');
}

/**
 * The call that makes what a binding is given (`createBox(rows)`): through `await` (the object the promise gives) and
 * `useMemo(() => createBox(rows), [rows])` (the object React keeps for the component, made by the function it is given).
 */
export function makingCall(mod: ModuleAnalysis, initializer: Ast.Node): Ast.Node {
  const k = mod.kind;
  let inner = skipOuter(mod, initializer);
  const memo = inner.kind === k.CallExpression ? memoValue(mod, inner as Ast.CallExpression) : undefined;
  if (memo) inner = skipOuter(mod, memo);
  if (inner.kind === k.AwaitExpression) inner = skipOuter(mod, (inner as Ast.AwaitExpression).expression);
  return inner;
}

/**
 * The types a package's object held in a `const` holds of the data it is made of (`createBox(rows)`, `new Fuse(rows)`:
 * `Todo` of `Box<Todo>`), where its methods that take one of them put more in (see `fillsOf`). Undefined for anything
 * else: a value the project makes, a package's value whose type arguments hold no schema data, or one the module holds.
 */
function packageContainer(mod: ModuleAnalysis, initializer: Ast.Node, name: Ast.Node): readonly Sync.Type[] | undefined {
  const k = mod.kind;
  const { TypeFlags, ObjectFlags } = mod.host.backend.sync;
  const inner = makingCall(mod, initializer);
  // (`Reflect.construct(Bag, [rows])`: the language's call, the package's object.)
  const reflected = inner.kind === k.CallExpression && textOf(mod, skipOuter(mod, (inner as Ast.CallExpression).expression)) === 'Reflect.construct';
  // (A `let` too: what it is set to later is followed with its writes, and what is put into either counts.)
  if ((inner.kind !== k.CallExpression && inner.kind !== k.NewExpression) || name.kind !== k.Identifier || name.parent?.kind !== k.VariableDeclaration ||
      !(reflected || packageCode(mod, inner as CallLike))) return undefined;
  // (In a function: one the module holds keeps data across renders and queries, which is said where it is read.)
  let scope: Ast.Node | undefined = name.parent;
  while (scope && !isFnNode(mod, scope)) scope = scope.parent;
  if (!scope) return undefined;
  // (A hook's: kept across renders, see `stateHook`.)
  const callee = nameNodeOf(mod, (inner as Ast.CallExpression).expression);
  if (callee?.kind === k.Identifier && /^use[A-Z]/.test((callee as Ast.Identifier).text)) return undefined;
  // (As written: `Reflect.construct(Bag, [rows]) as Bag<Todo>` is a Bag of them.)
  const type = withoutNullish(mod, typeAt(mod, initializer));
  if (!(type.flags & TypeFlags.Object) || !((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) || isContainerType(mod, type) ||
      mod.checker.isTupleType(type)) return undefined;
  const held = mod.facts.typeArguments(type).filter((argument) => mod.facts.direct(withoutNullish(mod, argument)).length > 0 || heldTypenames(mod, argument).length > 0);
  // (One that takes what it holds: a list, a Map or a promise of rows is not filled through its methods here.)
  return held.length && takesIn(mod, type, held, false, 0) !== 'none' ? held : undefined;
}

/**
 * How a value of `type` may carry one of `types` into what it is handed to (`positive`) or out of it: 'direct' where
 * it is one, or a list or union of them (`add(row: T)`, `reset(rows: readonly T[])`); 'hidden' where one comes through
 * a function's result or a property (`from(get: () => T[])`, `merge(other: Box<T>)`, `{ rows: T[] }`); 'none' where
 * it only comes out (`each(visit: (row: T) => void)`: a callback given rows reads them).
 */
export function takesIn(mod: ModuleAnalysis, type: Sync.Type, types: readonly Sync.Type[], positive: boolean, depth: number, seen?: Set<string>): 'direct' | 'hidden' | 'none' {
  const { TypeFlags, SignatureKind } = mod.host.backend.sync;
  // (Asked again of the same types from the top: the answer it gave.)
  if (!seen) {
    const asked = `${type.id}:${positive}:${types.map((each) => each.id).join(',')}`;
    let answer = mod.takenIn.get(asked);
    if (answer === undefined) mod.takenIn.set(asked, answer = takesIn(mod, type, types, positive, depth, new Set()));
    return answer;
  }
  if (depth > 6) return 'none';
  if (types.some((each) => each.id === type.id)) return positive ? 'direct' : 'none';
  const key = `${type.id}:${positive}`;
  if (seen.has(key)) return 'none';
  seen.add(key);
  const strongest = (ways: Iterable<'direct' | 'hidden' | 'none'>) => {
    let found: 'direct' | 'hidden' | 'none' = 'none';
    for (const way of ways) if (way === 'direct' || (way === 'hidden' && found === 'none')) found = way;
    return found;
  };
  if (type.flags & TypeFlags.UnionOrIntersection) {
    return strongest((type as Sync.UnionOrIntersectionType).getTypes().map((member) => takesIn(mod, member, types, positive, depth + 1, seen)));
  }
  // A method's own type parameter takes what its constraint does (`addNamed<U extends T & { text: string }>(item: U)`).
  if (type.isTypeParameter()) {
    const constraint = mod.checker.getBaseConstraintOfType(type);
    return constraint && constraint.id !== type.id ? takesIn(mod, constraint, types, positive, depth + 1, seen) : 'none';
  }
  if (!(type.flags & TypeFlags.Object)) return 'none';
  if (mod.facts.isArray(type) || mod.checker.isTupleType(type)) {
    const held = strongest(mod.facts.typeArguments(type).map((element) => takesIn(mod, element, types, positive, depth + 1, seen)));
    // A list that can be changed (`T[]`, not `readonly T[]`) handed to a callback as its own parameter takes in what it
    // holds (`update((items) => items.push(todo))`). (Deeper, `info.rows` of what a renderer is given, it is read.)
    if (held === 'none' && !positive && depth <= 1 && type.getSymbol()?.name === 'Array' &&
        mod.facts.typeArguments(type).some((element) => takesIn(mod, element, types, true, depth + 1, seen) !== 'none')) return 'hidden';
    return held;
  }
  for (const kind of [SignatureKind.Call, SignatureKind.Construct]) {
    for (const signature of mod.checker.getSignaturesOfType(type, kind)) {
      if (takesIn(mod, mod.checker.getReturnTypeOfSignature(signature), types, positive, depth + 1, seen) !== 'none') return 'hidden';
      for (let index = 0; index < signature.getParameters().length; index++) {
        if (takesIn(mod, mod.facts.parameterType(signature, index), types, !positive, depth + 1, seen) !== 'none') return 'hidden';
      }
    }
  }
  for (const property of mod.checker.getPropertiesOfType(type)) {
    if (takesIn(mod, mod.checker.getTypeOfSymbol(property), types, positive, depth + 1, seen) !== 'none') return 'hidden';
  }
  return 'none';
}

/**
 * What other package objects made of the same list as this one (`const a = store(list); const b = store(list)`) put in:
 * one may keep the list it is given and put into it, so what goes into `b` may come out of `a`. Why not, where the
 * other is not held in a `const` of a function (`store(list).add(todo)`).
 */
function sharedFills(mod: ModuleAnalysis, args: readonly Ast.Node[], name: Ast.Node, label: string): Ast.Node[] | string {
  const k = mod.kind;
  const out: Ast.Node[] = [];
  for (const arg of args) {
    const list = skipOuter(mod, arg);
    if (list.kind !== k.Identifier) continue;
    for (const reference of usesOfList(mod, list as Ast.Identifier)) {
      if (same(reference, list)) continue;
      const at = outermost(mod, reference);
      const made = at.parent;
      if (!made || (made.kind !== k.CallExpression && made.kind !== k.NewExpression) || !(made as Ast.CallExpression).arguments?.some((given) => same(given, at)) ||
          !packageCode(mod, made as CallLike)) continue;
      const typedBy = mod.facts.typeArguments(withoutNullish(mod, typeAt(mod, made)));
      if (!typedBy.length || takesIn(mod, withoutNullish(mod, typeAt(mod, made)), typedBy, false, 0) === 'none') continue;
      const outer = outermost(mod, made);
      const held = outer.parent?.kind === k.VariableDeclaration && same((outer.parent as Ast.VariableDeclaration).initializer, outer) ? (outer.parent as Ast.VariableDeclaration).name : undefined;
      const kept = held && !same(held, name) ? packageContainer(mod, made, held) : undefined;
      if (!kept) {
        return `"${label}" is made of "${textOf(mod, list)}", which is also given to "${shortText(mod, made)}" at line ${lineOf(mod, made)}, and what that puts into it ` +
          `is not followed. Make "${label}" of a copy ([...${textOf(mod, list)}]), or put the data in through "${label}" alone`;
      }
      const madeBy = mod.fillMadeBy;
      mod.fillMadeBy = made;
      const fills = fillsOf(mod, held as Ast.Identifier, textOf(mod, held!), undefined, false, kept);
      mod.fillMadeBy = madeBy;
      if (typeof fills === 'string') return fills;
      out.push(...fills ?? []);
    }
  }
  return out;
}

/**
 * Schema data put into a package's object through its methods (`box.add(todo)`, `box.from(() => todos)`) where the
 * object is not one the compiler follows (`fillsOf`: a binding of a function made by the package's call): a parameter, a
 * property, a value a function of the project returns. What reads it reads what is put in, and that cannot be followed
 * back to here, as with a property set (`storeInProperty`).
 */
export function checkPackageFills(mod: ModuleAnalysis, calls: readonly CallLike[]): void {
  const k = mod.kind;
  const { SignatureKind } = mod.host.backend.sync;
  for (const call of calls) {
    if (call.kind !== k.CallExpression || call.getSourceFile().fileName !== mod.file) continue;
    const callee = skipOuter(mod, (call as Ast.CallExpression).expression);
    if (callee.kind !== k.PropertyAccessExpression || !packageCode(mod, call)) continue;
    const receiver = withoutNullish(mod, typeAt(mod, (callee as Ast.PropertyAccessExpression).expression));
    if (!(receiver.flags & mod.host.backend.sync.TypeFlags.Object) || isContainerType(mod, receiver) || mod.checker.isTupleType(receiver)) continue;
    const held = mod.facts.typeArguments(receiver).filter((argument) => mod.facts.direct(withoutNullish(mod, argument)).length > 0 || heldTypenames(mod, argument).length > 0);
    if (!held.length) continue;
    // (A method whose result holds what the object does, `_(todos).sortBy('text')`, hands what it is given on in it: followed there.)
    const mentions = (type: Sync.Type, depth: number): boolean => held.some((each) => each.id === type.id) || (depth < 3 &&
      (type.flags & mod.host.backend.sync.TypeFlags.UnionOrIntersection ? (type as Sync.UnionOrIntersectionType).getTypes().some((member) => mentions(member, depth + 1))
        : mod.facts.typeArguments(type).some((argument) => mentions(argument, depth + 1))));
    if (mentions(withoutNullish(mod, typeAt(mod, call)), 0)) continue;
    const signatures = mod.checker.getSignaturesOfType(withoutNullish(mod, typeAt(mod, callee)), SignatureKind.Call);
    (call as Ast.CallExpression).arguments.forEach((arg, index) => {
      if (mod.packageFills.has(keyOf(arg))) return;
      const ways = signatures.map((signature) => takesIn(mod, mod.facts.parameterType(signature, index), held, true, 0));
      const given = arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg;
      const data = ways.includes('direct') ? carriedAt(mod, given) : ways.includes('hidden') ? ['schema'] : [];
      if (!data.length) return;
      // (Followed where it is made: what is put in here is counted when what holds it is resolved.)
      let root: Ast.Node = skipOuter(mod, (callee as Ast.PropertyAccessExpression).expression);
      while (root.kind === k.PropertyAccessExpression) root = skipOuter(mod, (root as Ast.PropertyAccessExpression).expression);
      if (root.kind === k.Identifier) resolve(mod, root);
      if (mod.packageFills.has(keyOf(arg))) return;
      // (The method puts it into another argument that holds such rows and is not itself put in, `adapter.addOne(state,
      // row)` of Redux Toolkit: that one holds it, not the object the method is called on.)
      const into = (call as Ast.CallExpression).arguments.find((other, at) => at !== index && other.kind !== k.SpreadElement &&
        held.some((each) => typeMentions(mod, withoutNullish(mod, typeAt(mod, other)), each.id, 0)) &&
        signatures.every((signature) => takesIn(mod, mod.facts.parameterType(signature, at), held, true, 0) === 'none'));
      if (into) {
        const holder = textOf(mod, into);
        reportAt(mod, 'error', codes.slotNotTraceable, given,
          `Cannot see what reads the ${data.join(' | ')} data "${textOf(mod, callee)}" puts into "${holder}" here: "${holder}" is not an object this function makes ` +
          `and keeps in a variable, and reads of what is put into it cannot be followed back to here. Make it and fill it in the function that reads it, or ${storageHint()}`,
          { recipe: 'keep-the-id' });
        return;
      }
      const target = textOf(mod, (callee as Ast.PropertyAccessExpression).expression);
      reportAt(mod, 'error', codes.slotNotTraceable, given,
        `Cannot see what reads the ${data.join(' | ')} data put into "${target}" here: "${target}" is not an object this function makes with the package's call and ` +
        `keeps in a variable, and reads of what is put into it cannot be followed back to here. Make it and fill it in the function that reads it, or ${storageHint()}`,
        { recipe: 'keep-the-id' });
    });
  }
}

/**
 * For `fillsOf`: a package's object kept by React for the component, in a binding of its own (`const ref = useRef(box)`,
 * `const [kept] = useState(box)`): the same object under another name, followed as a const is. Through the ref, what
 * `ref.current` is used for (`ref.current.add(row)`); through the state, its first element. Where the ref leaves (handed
 * on, returned, kept), what goes into it is not followed (`hidden`). False where the call is no such hook, for the
 * caller to go on.
 */
function keptByHook(mod: ModuleAnalysis, call: Ast.CallExpression, depth: number, to: { put(current: Ast.Node): void; held(binding: Ast.Node, symbol: Sync.Symbol): void; hidden(at: Ast.Node): void }): boolean {
  const k = mod.kind;
  if (depth >= 8) return false;
  const hook = hookName(mod, call.expression);
  if ((hook !== 'useRef' && hook !== 'useState') || !isExternalCall(mod, call)) return false;
  const made = outermost(mod, call);
  const declaration = made.parent;
  if (declaration?.kind !== k.VariableDeclaration || !same((declaration as Ast.VariableDeclaration).initializer, made)) return false;
  const bound = (declaration as Ast.VariableDeclaration).name;
  if (hook === 'useRef' && bound.kind === k.Identifier) {
    const ref = mod.checker.getSymbolAtLocation(bound);
    if (!ref) return false;
    for (const handle of symbolReferences(mod, ref)) {
      const reference = handle.resolve();
      if (!reference || same(reference, bound)) continue;
      const at = outermost(mod, reference);
      const access = at.parent;
      if (access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, at) && (access as Ast.PropertyAccessExpression).name.text === 'current') {
        // (Set to another object, `ref.current = other`: that one is the ref's from then on, and this one holds what it did.)
        if (!writtenAt(mod, access)) to.put(outermost(mod, access));
      } else if (!isDependencyList(mod, access)) to.hidden(call);
    }
    return true;
  }
  if (hook === 'useState' && bound.kind === k.ArrayBindingPattern) {
    // (Its setter puts another object in its place, followed as the state's values are; one changed in an updater,
    // `setKept((prev) => (prev.add(row), prev))`, is said there, as a parameter's is.)
    const first = (bound as Ast.ArrayBindingPattern).elements[0];
    const named = (element: Ast.Node | undefined) => {
      const name = element?.kind === k.BindingElement ? (element as Ast.BindingElement).name : undefined;
      return name?.kind === k.Identifier ? name : undefined;
    };
    const firstName = named(first);
    const held = firstName && mod.checker.getSymbolAtLocation(firstName);
    if (held) to.held(firstName, held);
    return true;
  }
  return false;
}

/**
 * The names some binding of the module has that is not made where it is declared (a parameter, `for (const rows of lists)`, a
 * pattern, `const rows = box.rows`): it may be a list another binding of the same name holds. By the syntax alone.
 */
function namesGiven(mod: ModuleAnalysis): ReadonlySet<string> {
  if (mod.givenNames) return mod.givenNames;
  const k = mod.kind;
  const names = mod.givenNames = new Set<string>();
  const visit = (node: Ast.Node): void => {
    const { name, initializer } = node as Ast.VariableDeclaration;
    if ((node.kind === k.Parameter || node.kind === k.BindingElement || node.kind === k.VariableDeclaration) && name?.kind === k.Identifier) {
      const made = node.kind === k.VariableDeclaration && initializer ? skipOuter(mod, initializer).kind : undefined;
      if (made !== k.ArrayLiteralExpression && made !== k.ObjectLiteralExpression && made !== k.NewExpression) names.add((name as Ast.Identifier).text);
    }
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
  return names;
}

/**
 * Whether the checker has to be asked what is put into a binding of this name, or into its `member`: 'none' where nothing
 * is, by the syntax alone (see `fillNames`); 'local' where only its own names are; 'references' where a list taken out of
 * it, a copy, something it is kept in or a function given it may be filled. Bindings of one name share the answer.
 */
function fillSearch(mod: ModuleAnalysis, name: string, member: string | undefined): 'none' | 'local' | 'references' {
  const { filled, fillers, again, takenOut, copied, members, kept } = fillNames(mod);
  if (member ? members.has(`${name}\0${member}`) || members.has(`${name}\0`) : copied.has(name)) return 'references';
  // (Only where something else is filled: a list taken out, or a function given it. Also something else of the same name:
  // `function add(items, todo) { items.push(todo); }`, given another `items`.)
  if (!member && takenOut.has(name) && (fillers.size > (fillers.has(name) ? 1 : 0) || (fillers.has(name) && namesGiven(mod).has(name)))) return 'references';
  // Kept in an object or a list that is filled (`const lists = { open }; lists.open.push(todo)`).
  if (!member && kept.has(name) && [...fillers].some((each) => each !== name || namesGiven(mod).has(name))) return 'references';
  const names = new Set([name]);
  for (const each of names) {
    if (filled.has(each)) return 'local';
    for (const other of again.get(each) ?? []) names.add(other);
  }
  return 'none';
}

/**
 * What the code puts into a container it makes (`list.push(todo)`, `list[i] = todo`,
 * `map.set(key, todo)`), through its name, a `const` that names it again, or, with
 * `member`, a property of the object it is made in (`acc.open.push(todo)`). Undefined
 * when nothing put in may be schema data; why not, when it is handed to code that may
 * put other data in.
 */
export function fillsOf(mod: ModuleAnalysis, name: Ast.Identifier, label: string, member?: string, force = false, typedBy?: readonly Sync.Type[]): Ast.Node[] | string | undefined {
  const k = mod.kind;
  const key = name.text + '\0' + (member ?? '');
  let search = force || typedBy ? 'references' as const : mod.fillSearches.get(key);
  if (!search) {
    search = fillSearch(mod, name.text, member);
    mod.fillSearches.set(key, search);
  }
  if (search !== 'references' && filledElsewhere(mod, name.text, member)) search = 'references';
  if (search === 'none') return undefined;
  // Without asking the checker: what is put in through the names it has in its scope. Values that are
  // not schema data (`out.push(value * 2)`) leave the binding as it is.
  // (Nothing put in at all: undefined, as when the filter above fails, so a list handed on before it is filled is still found.)
  if (search === 'local') {
    const syntactic = syntacticPuts(mod, name, member);
    if (!syntactic.some((node) => {
      const put = resolve(mod, node.kind === k.SpreadElement ? (node as Ast.SpreadElement).expression : node);
      return put === CYCLE || put.targets.length > 0 || !!put.why || !!put.members || !!put.lazy || !!put.param;
    })) return syntactic.length ? [] : undefined;
  }
  const symbol = mod.checker.getSymbolAtLocation(name);
  if (!symbol) return undefined;
  const f = new FillSearch(label, member, typedBy);
  fillScan(mod, f, name, symbol, 0);
  const { filled, escape, returned, hiddenBy, heldWhy } = f;
  if (heldWhy) return heldWhy;
  if (hiddenBy) {
    return `"${label}" is given data at line ${lineOf(mod, hiddenBy)} ("${shortText(mod, hiddenBy)}") in a way the compiler does not follow: through a function, ` +
      'code out of sight, or something it gives back. Put the data in where it is read, with a method that takes it as it is, or read the data you put in';
  }
  if (returned) {
    return `"${label}" is returned at line ${lineOf(mod, returned)}, and where it goes its methods may put other data into it, which the compiler ` +
      'does not follow. Read it in the function that makes it, or return what is read of it';
  }
  const puts = filled.map((node) => (node.kind === k.SpreadElement ? (node as Ast.SpreadElement).expression : node));
  // Nothing put in is schema data (`out.push(value * 2)`): the binding is as it is.
  if (!puts.some((node) => {
    const put = resolve(mod, node);
    return put === CYCLE || put.targets.length > 0 || !!put.why || !!put.members || !!put.lazy || !!put.param;
  })) {
    // Typed to hold schema data, and handed on before anything is put in (`fill(list, todo)`): that is where it may be filled.
    // (A package's object handed on: its methods may put data in where it goes.)
    if (typedBy && escape) {
      return `"${label}" is handed on at line ${lineOf(mod, escape)} ("${shortText(mod, escape.parent!.kind === k.ShorthandPropertyAssignment ? escape.parent!.parent! : escape.parent!)}"), ` +
        'where its methods may put data into it that the compiler does not follow. Fill it where it is read, with its methods that take the data, and pass on what is read of it';
    }
    if (!force || !escape) return undefined;
    return `"${label}" is handed on at line ${lineOf(mod, escape)} ("${shortText(mod, escape.parent!.kind === k.ShorthandPropertyAssignment ? escape.parent!.parent! : escape.parent!)}"), where code may put schema data into it that the compiler does not follow. ` +
      fillAdvice(mod, name, label, escape);
  }
  if (!escape) return puts;
  return `"${label}" is filled at line ${lineOf(mod, filled[0]!)}, and handed on at line ${lineOf(mod, escape)} ("${shortText(mod, escape.parent!.kind === k.ShorthandPropertyAssignment ? escape.parent!.parent! : escape.parent!)}"), ` +
    'where code may put other data into it. ' + (typedBy ? 'Fill it where it is read, with its methods that take the data, and pass on what is read of it' : fillAdvice(mod, name, label, escape));
}

function fillPutBy(mod: ModuleAnalysis, f: FillSearch, access: Ast.PropertyAccessExpression | Ast.ElementAccessExpression): void {
  const k = mod.kind;
  const { label, typedBy, filled } = f;
  const callee = outermost(mod, access);
  const call = callee.parent;
  const called = call?.kind === k.CallExpression && same((call as Ast.CallExpression).expression, callee);
  // A package's object: what its method takes where its type is what the object holds (`add(doc: T)`, `reset(docs: T[])`).
  // Taken another way (`from(() => docs)`), or given back in something that takes more (`group()`, a builder's `this`,
  // a list of its own changed in place: `rows().push(doc)`, `items.push(doc)`), or a method taken off it (`box.add.bind(box)`,
  // `const f = box.add`), what goes in is not followed: handed on. (A property set, `box.items = rows`, is said where it is set.)
  if (typedBy) {
    if (called) {
      const signatures = mod.checker.getSignaturesOfType(withoutNullish(mod, typeAt(mod, access)), mod.host.backend.sync.SignatureKind.Call);
      (call as Ast.CallExpression).arguments.forEach((arg, index) => {
        const ways = signatures.map((signature) => takesIn(mod, mod.facts.parameterType(signature, index), typedBy, true, 0));
        if (ways.includes('direct')) filled.push(arg);
        else if (ways.includes('hidden')) f.hiddenBy ??= call;
        if (ways.some((way) => way !== 'none')) mod.packageFills.set(keyOf(arg), mod.fillMadeBy);
      });
    } else {
      if (writtenAt(mod, access)) return;
    }
    const at = called ? call! : access;
    const result = withoutNullish(mod, typeAt(mod, at));
    if (!mod.facts.isArray(result) && !mod.checker.isTupleType(result) && takesIn(mod, result, typedBy, false, 0) !== 'none') f.hiddenBy ??= at;
    else if (mod.facts.isArray(result) && takesIn(mod, result, typedBy, true, 0) !== 'none') {
      const outer = outermost(mod, at).parent;
      if (outer?.kind === k.PropertyAccessExpression && ['push', 'unshift', 'splice', 'fill', 'copyWithin'].includes((outer as Ast.PropertyAccessExpression).name.text) ||
          outer?.kind === k.ElementAccessExpression && writtenAt(mod, outer) ||
          outer?.kind === k.VariableDeclaration && (outer as Ast.VariableDeclaration).name.kind === k.Identifier && !isConstName(mod, (outer as Ast.VariableDeclaration).name)) {
        f.hiddenBy ??= at;
      } else if (outer?.kind === k.VariableDeclaration && (outer as Ast.VariableDeclaration).name.kind === k.Identifier) {
        // `const rows = helper.rows(); rows.push(doc)`: what goes into the list it gives back may go into it.
        const alias = mod.checker.getSymbolAtLocation((outer as Ast.VariableDeclaration).name);
        if (alias && fillsOf(mod, (outer as Ast.VariableDeclaration).name as Ast.Identifier, label, undefined, true)) f.hiddenBy ??= at;
      }
    }
    return;
  }
  if (!called) return;
  const method = calleeMember(mod, access)?.name;
  const args = (call as Ast.CallExpression).arguments;
  if (method === 'push' || method === 'unshift' || method === 'add') filled.push(...args);
  else if (method === 'splice') filled.push(...args.slice(2));
  else if (method === 'fill') filled.push(...args.slice(0, 1));
  // A Map's keys and values both: `[...map]` hands out pairs of them.
  else if (method === 'set') filled.push(...args.slice(0, 2));
}

// `shared`: a copy of it (`new Map(groups)`), which shares the lists in it but not itself: what is put into those
// lists counts, and what is put into the copy itself (`copy.set(key, other)`) is the copy's alone.
function fillScan(mod: ModuleAnalysis, f: FillSearch, binding: Ast.Node, owner: Sync.Symbol, depth: number, shared = false): void {
  const k = mod.kind;
  const { member } = f;
  f.scanned.add(owner.id);
  for (const handle of symbolReferences(mod, owner)) {
    const reference = handle.resolve();
    // (Its declaration, where it is followed from an assignment: `let into = open; into = done`.)
    if (!reference || same(reference, binding) || (reference.parent?.kind === k.VariableDeclaration && same((reference.parent as Ast.VariableDeclaration).name, reference))) continue;
    let node = outermost(mod, reference);
    if (member) {
      // Only `acc.open` puts into or hands on the list; `acc.done` is another, and `acc` handed on hands on all of them.
      const access = node.parent;
      if (access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, node)) {
        if ((access as Ast.PropertyAccessExpression).name.text !== member) continue;
        node = outermost(mod, access);
      } else if (access?.kind === k.ElementAccessExpression && same((access as Ast.ElementAccessExpression).expression, node)) {
        // `groups[todo.done ? 'a' : 'b']` is this member's list when the key may name it, another's when it cannot;
        // written whole (`groups[key] = list`), it may be any.
        const made = madeAt(mod, access);
        if (made) fillUse(mod, f, made, depth);
        else if (writtenAt(mod, access)) f.escape ??= node;
        else if (mayBeKey(mod, (access as Ast.ElementAccessExpression).argumentExpression, member)) fillUse(mod, f, outermost(mod, access), depth);
        continue;
      }
    }
    fillUse(mod, f, node, depth, shared);
  }
}

/**
 * A new list written where none was, `groups[key] ??= []`, `groups[key] = []`: what the whole gives, `(groups[key] ??=
 * []).push(todo)`, is the list under that key, the one there or the new one. (Under any key: the member read may be it.)
 */
function madeAt(mod: ModuleAnalysis, access: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  const written = outermost(mod, access);
  const binary = written.parent as Ast.BinaryExpression | undefined;
  if (binary?.kind !== k.BinaryExpression || !same(binary.left, written) || !isEmptyContainer(mod, skipOuter(mod, binary.right))) return undefined;
  const operator = binary.operatorToken.kind;
  return operator === k.EqualsToken || operator === k.QuestionQuestionEqualsToken || operator === k.BarBarEqualsToken ? outermost(mod, binary) : undefined;
}

// A list in it, or taken out of it, is the container's own: what is put into it is put into the container.
function fillList(mod: ModuleAnalysis, f: FillSearch, node: Ast.Node, depth: number): void {
  const k = mod.kind;
  if (depth >= 8) f.escape ??= node;
  else if (node.kind === k.Identifier) {
    const alias = mod.checker.getSymbolAtLocation(node);
    if (alias) fillScan(mod, f, node, alias, depth + 1);
  } else if (node.kind === k.ArrayBindingPattern || node.kind === k.ObjectBindingPattern) {
    for (const element of (node as Ast.ArrayBindingPattern).elements) {
      const bound = element.kind === k.BindingElement ? (element as Ast.BindingElement).name : undefined;
      if (bound && isContainerType(mod, typeAt(mod, bound))) fillList(mod, f, bound, depth);
    }
  } else fillUse(mod, f, node, depth + 1);
}

function fillUse(mod: ModuleAnalysis, f: FillSearch, start: Ast.Node, depth: number, shared = false): void {
  const k = mod.kind;
  const { label, member, typedBy, filled } = f;
  let node = start;
  // Each list of it handed to a function of the project (`fill(todo, ...lists)`): handed on.
  const spread = node.parent?.kind === k.SpreadElement && node.parent.parent?.kind === k.CallExpression ? node.parent.parent as Ast.CallExpression : undefined;
  if (spread && !typedBy && holdsContainers(mod, typeAt(mod, node))) {
    const at = spread.arguments.findIndex((each) => same(each, node.parent));
    const put = calleeBodies(mod, spread).flatMap((fn) => putsOf(mod, fn, at))[0];
    if (put) f.heldWhy ??= `"${label}" is handed on at line ${lineOf(mod, spread)} ("${shortText(mod, spread)}"), where data is put into its lists at ${mod.host.position(put.at)}, ` +
      `which the compiler does not follow through a rest parameter. Hand "${label}" itself to a parameter of its own, or fill it where it is read`;
    return;
  }
  if (!member && !typedBy) {
    // A list in it (`m.get(key)!.push(todo)`, `(rec[key] ??= []).push(todo)`, `const list = rec[key] ?? (rec[key] = [])`):
    // what is put into that list is put into it (what reads it hands out the lists' items too).
    const element = elementOfContainer(mod, node, (at: Ast.Node) => outermost(mod, at));
    // `rows[1] ??= todo`: put in where nothing was there.
    const place = node.parent?.kind === k.ElementAccessExpression || node.parent?.kind === k.PropertyAccessExpression ? node.parent : undefined;
    if (!shared && element && place) putThere(mod, f, place);
    if (element) {
      let at = element;
      while (at.parent?.kind === k.ConditionalExpression && !same((at.parent as Ast.ConditionalExpression).condition, at)) at = outermost(mod, at.parent);
      const up = at.parent;
      if (up?.kind === k.VariableDeclaration && same((up as Ast.VariableDeclaration).initializer, at) && (up as Ast.VariableDeclaration).name.kind === k.Identifier) {
        // (An item, `const selected = byId.get(id)`, is data: what is written into it is said there.)
        if (!mod.facts.direct(withoutNullish(mod, typeAt(mod, (up as Ast.VariableDeclaration).name))).length) fillList(mod, f, (up as Ast.VariableDeclaration).name, depth);
      } else if (isContainerType(mod, typeAt(mod, at))) fillList(mod, f, at, depth);
      else if (up?.kind === k.PropertyAccessExpression && same((up as Ast.PropertyAccessExpression).expression, at)) fillPutBy(mod, f, up as Ast.PropertyAccessExpression);
      return;
    }
    // Lists taken out of it (`for (const list of m.values())`, `m.forEach((list) => ...)`, `Object.values(rec)`).
    const taken = takenOut(mod, node, (at: Ast.Node) => outermost(mod, at));
    if (taken) {
      for (const item of taken) fillList(mod, f, item, depth);
      return;
    }
  }
  // `(open ? a : b).push(todo)`, `(rows ?? []).push(todo)`: any of them is filled. Where the whole goes, it goes (`return ok && box`).
  for (;;) {
    const up = node.parent;
    if (up?.kind === k.ConditionalExpression ? same((up as Ast.ConditionalExpression).condition, node) : !up || !givesOperand(mod, up, node)) break;
    // `into = rows`: one more name for it.
    if (isAssignment(mod, up!)) {
      const name = skipOuter(mod, up.left);
      if (name.kind !== k.Identifier) break;
      fillAgain(mod, f, node, name as Ast.Identifier, depth, shared);
    }
    node = outermost(mod, up!);
  }
  const parent = node.parent;
  // (`into = rows;`, `ok && add(rows);`: what the whole gives goes nowhere. A call as it is, `lists.forEach(fill);`, is where it goes.)
  if (!parent || (parent.kind === k.ExpressionStatement && !same(node, start))) return;
  // A list of a hook's dependencies (`useEffect(() => ..., [box])`): React compares what is in it, nothing reads through it.
  if (isDependencyList(mod, parent)) return;
  // Rendered, or a prop (`<List rows={open} />`): a component of the project that puts data into it is refused there.
  // So too in an object or a list written in the prop (`<Rows value={{ open, done }}>`).
  if (!typedBy) {
    let written: Ast.Node | undefined = parent;
    while (written && (written.kind === k.ShorthandPropertyAssignment || written.kind === k.PropertyAssignment || written.kind === k.ObjectLiteralExpression ||
      written.kind === k.ArrayLiteralExpression || isWrapper(mod, written))) written = written.parent;
    if (written?.kind === k.JsxExpression || written?.kind === k.JsxSpreadAttribute) return;
  }
  if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, node)) {
    if (shared) return;
    // `rec.own = todo` on a record puts it in, as `rec[key] = todo` does.
    if (!member && writtenAt(mod, parent) && isRecordType(mod, typeAt(mod, node))) {
      putThere(mod, f, parent);
      return;
    }
    fillPutBy(mod, f, parent as Ast.PropertyAccessExpression);
    return;
  }
  // Tested (`if (!list)`, `list === undefined`, `list ? ... : ...`, `list && ...`): read.
  if ((parent.kind === k.ConditionalExpression && same((parent as Ast.ConditionalExpression).condition, node)) ||
      (parent.kind === k.BinaryExpression && (parent as Ast.BinaryExpression).operatorToken.kind === k.AmpersandAmpersandToken && same((parent as Ast.BinaryExpression).left, node))) return;
  if ((parent.kind === k.PrefixUnaryExpression && (parent as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) ||
      (parent.kind === k.IfStatement && same((parent as Ast.IfStatement).expression, node)) ||
      (parent.kind === k.BinaryExpression && [k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken]
        .includes((parent as Ast.BinaryExpression).operatorToken.kind))) return;
  if (parent.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, node)) {
    // `list[i] = todo` puts it in; `list[0]` reads. (A package's object by key, `box['add'](todo)`: not followed.)
    if (!shared && writtenAt(mod, parent)) putThere(mod, f, parent);
    else if (typedBy) f.hiddenBy ??= parent;
    // `list['push'](todo)`: as `list.push(todo)`.
    else if (!shared) fillPutBy(mod, f, parent as Ast.ElementAccessExpression);
    return;
  }
  // Assigned (`list = list.concat(todo)`): what it is assigned is followed with the binding's writes.
  if (isAssignment(mod, parent) && same(parent.left, node)) return;
  // Read where it is: iterated (also its keys), spread into a list, returned, or given to code out of sight (which does not write it).
  // (Copied into an object, `{ ...acc, [key]: [...(acc[key] ?? []), todo] }`, it is read: the copy is another object.)
  // (A package's object returned or exported leaves sight: where it goes, its methods may put more in.)
  if (typedBy && (parent.kind === k.ReturnStatement || parent.kind === k.ExportAssignment || parent.kind === k.ExportSpecifier ||
      (parent.kind === k.ArrowFunction && same((parent as Ast.ArrowFunction).body, node)))) {
    f.escape ??= node;
    f.returned ??= node;
    return;
  }
  // (A package's object spread into another, `{ ...box }`: the copy shares what it keeps.)
  if (typedBy && parent.kind === k.SpreadAssignment) {
    f.hiddenBy ??= parent.parent;
    return;
  }
  if (parent.kind === k.ForOfStatement || parent.kind === k.ForInStatement || parent.kind === k.SpreadElement || parent.kind === k.SpreadAssignment ||
      parent.kind === k.ReturnStatement) return;
  // Returned as an arrow function's body (`(kept, todo) => (todo.done ? kept : [...kept, todo])`).
  if (parent.kind === k.ArrowFunction && same((parent as Ast.ArrowFunction).body, node)) return;
  // Returned in an object the function makes (`return { open, done }`): read where it is too.
  if ((parent.kind === k.ShorthandPropertyAssignment || (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, node))) &&
      skipOuterUp(mod, parent.parent?.parent).kind === k.ReturnStatement) {
    if (typedBy) {
      f.escape ??= node;
      f.returned ??= node;
    }
    return;
  }
  // Kept in an object made here (`const lists = { open, done }`), and filled through it (`lists.open.push(todo)`).
  if (!member && node.kind === k.Identifier &&
      (parent.kind === k.ShorthandPropertyAssignment || (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, node)))) {
    const literal = parent.parent;
    const holder = literal && skipOuterUp(mod, literal.parent);
    const property = nameOfProperty(mod, (parent as Ast.PropertyAssignment).name);
    if (literal?.kind === k.ObjectLiteralExpression && holder?.kind === k.VariableDeclaration && property &&
        same(skipOuter(mod, (holder as Ast.VariableDeclaration).initializer!), literal) &&
        (holder as Ast.VariableDeclaration).name.kind === k.Identifier && isConstName(mod, (holder as Ast.VariableDeclaration).name)) {
      const held = (holder as Ast.VariableDeclaration).name as Ast.Identifier;
      const through = fillsOf(mod, held, `${held.text}.${property}`, property, false, typedBy);
      if (typeof through === 'string') f.heldWhy ??= through;
      else if (through) filled.push(...through);
      return;
    }
  }
  if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node)) {
    const declared = (parent as Ast.VariableDeclaration).name;
    // Taken apart (`const [first, ...rest] = list`): read. (A package's object's methods taken off it, `const { add } = box`: not followed.)
    if (declared.kind === k.ArrayBindingPattern || declared.kind === k.ObjectBindingPattern) {
      if (typedBy) f.hiddenBy ??= parent;
      return;
    }
    // Another name for it (`const out = list`): what goes through that name counts too. (For a member, `const out =
    // acc.open`, the list itself.) A `let` too, whatever else it is set to: what goes through it may go into either.
    if (declared.kind === k.Identifier) {
      fillAgain(mod, f, node, declared as Ast.Identifier, depth, shared);
      return;
    }
  }
  // A copy (`const copy = new Map(groups)`, `new Map(groups).get(key)!.push(todo)`) holds the same lists: what is put
  // into them through it is put into these. What is put into the copy itself (`copy.set(key, other)`) is not (see `shared`).
  if (!member && parent.kind === k.NewExpression && isContainer(mod, parent) && same((parent as Ast.NewExpression).arguments?.[0], node) && depth < 8) {
    // Held in a `let` too: what it holds later only adds.
    const copy = outermost(mod, parent);
    const declared = copy.parent?.kind === k.VariableDeclaration && same((copy.parent as Ast.VariableDeclaration).initializer, copy) ? (copy.parent as Ast.VariableDeclaration).name : undefined;
    const alias = declared?.kind === k.Identifier ? mod.checker.getSymbolAtLocation(declared) : undefined;
    if (alias) fillScan(mod, f, declared!, alias, depth + 1, true);
    else fillUse(mod, f, copy, depth + 1, true);
    return;
  }
  if (typedBy && parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node) && keptByHook(mod, parent as Ast.CallExpression, depth, {
    put: (current) => fillUse(mod, f, current, depth + 1),
    held: (binding, symbol) => fillScan(mod, f, binding, symbol, depth + 1),
    hidden: (at) => { f.hiddenBy ??= at; },
  })) return;
  if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && !same((parent as Ast.CallExpression).expression, node)) {
    if (fillCall(mod, f, node, parent, depth, shared)) return;
  }
  f.escape ??= node;
}

/** Whether an expression may be one of its operands as it is: `a ?? b`, `a || b`, `a && b` (the right), `(a, b)`, `x = b`, `x ??= b`. */
function givesOperand(mod: ModuleAnalysis, node: Ast.Node, operand: Ast.Node): boolean {
  const k = mod.kind;
  if (node.kind !== k.BinaryExpression) return false;
  const { right, operatorToken: { kind: operator } } = node as Ast.BinaryExpression;
  if (operator === k.BarBarToken || operator === k.QuestionQuestionToken) return true;
  return same(right, operand) && (operator === k.AmpersandAmpersandToken || operator === k.CommaToken || (isAssignment(mod, node) && keepsWhatIsSet(mod, node)));
}

/** One more name for the container, or for the member of it that is searched for (`const out = acc.open`): what goes through that name goes into it. */
function fillAgain(mod: ModuleAnalysis, f: FillSearch, node: Ast.Node, name: Ast.Identifier, depth: number, shared: boolean): void {
  if (depth >= 8) {
    f.escape ??= node;
    return;
  }
  if (f.member && skipOuter(mod, node).kind !== mod.kind.Identifier) {
    const through = fillsOf(mod, name, f.label, undefined, true, f.typedBy);
    if (typeof through === 'string') f.heldWhy ??= through;
    else if (through) f.filled.push(...through);
    return;
  }
  const symbol = mod.checker.getSymbolAtLocation(name);
  if (!symbol) f.escape ??= node;
  else if (!f.scanned.has(symbol.id)) fillScan(mod, f, name, symbol, depth + 1, shared);
}

/** What an assignment, a pattern or a loop puts at a place of the container (`rows[0] = todo`, `[rows[0]] = [todo]`). */
function putThere(mod: ModuleAnalysis, f: FillSearch, place: Ast.Node): void {
  const put = valuesPut(mod, place);
  if (put) f.filled.push(...put);
  else if (put === undefined) f.hiddenBy ??= writtenAt(mod, place);
}

/** A call or `new` it is handed to (not the one it is the callee of): what the function puts in. True where that settles it. */
function fillCall(mod: ModuleAnalysis, f: FillSearch, node: Ast.Node, parent: Ast.Node, depth: number, shared: boolean): boolean {
  const k = mod.kind;
  const { label, member, typedBy, filled } = f;
  // `Array.prototype.push.call(list, todo)`: a method run on it, which may put data in.
  const callee = skipOuter(mod, (parent as Ast.CallExpression).expression);
  // (The container itself, not the member filled.)
  const whole = node.kind === k.Identifier;
  const indirect = callee.kind === k.PropertyAccessExpression && ['call', 'apply'].includes((callee as Ast.PropertyAccessExpression).name.text);
  if (!typedBy && !shared && depth < 8 && parent.kind === k.CallExpression && !(member && whole)) fillKept(mod, f, node, parent as Ast.CallExpression, depth);
  // `const add = flag ? addTodo : addOther; add(list, todo)`: what each function it may be puts in, not the one the
  // checker names; one the compiler cannot follow, or code that does not show what it puts in, hands it on.
  const values = !indirect && parent.kind === k.CallExpression ? valueCallees(mod, parent as Ast.CallExpression) : undefined;
  if (values) {
    const fns = values.unknown || (member && whole) ? [] : values.fns.map((fn) => implementationOf(mod, fn) ?? fn);
    const puts = fns.map((fn) => (fn.body ? helperFills(mod, parent as Ast.CallExpression, fn, node, label, typedBy) : undefined));
    if (fns.length) fillBack(mod, f, node, parent as Ast.CallExpression, fns, depth, shared);
    if (fns.length && puts.every((put) => put !== undefined)) {
      for (const put of puts) {
        if (typeof put === 'string') f.heldWhy ??= put;
        else filled.push(...put!);
      }
      return true;
    }
    f.escape ??= node;
    return true;
  }
  const declaration = signatureOf(mod, parent as Ast.CallExpression).declaration;
  const fn = declaration && !isExternalPath(declaration.path) ? declaration.resolve() : undefined;
  if (!indirect && (!fn || (isFnNode(mod, fn) && !fn.body))) {
    // A package's object handed to code out of sight with what it holds (`addAll(box, rows)`), or that gives it back or
    // keeps it (`useRef(box)`, `keep(box)`, `list.push(box)`): what goes into it there is not followed.
    if (typedBy) {
      const callee = skipOuter(mod, (parent as Ast.CallExpression).expression);
      const itself = [withoutNullish(mod, typeAt(mod, node))];
      if ((parent as Ast.CallExpression).arguments?.some((arg) => !same(arg, node) && takesIn(mod, typeAt(mod, arg), typedBy, true, 0) !== 'none') ||
          takesIn(mod, typeAt(mod, parent), itself, true, 0) !== 'none' ||
          (callee.kind === k.PropertyAccessExpression && takesIn(mod, typeAt(mod, (callee as Ast.PropertyAccessExpression).expression), itself, true, 0) !== 'none')) f.hiddenBy ??= parent;
    }
    return true;
  }
  // A function of this module that fills it (`addTo(groups, key, todo)`): what it puts in, as this call passes it.
  if (!indirect && fn && isFnNode(mod, fn) && parent.kind === k.CallExpression) {
    fillBack(mod, f, node, parent as Ast.CallExpression, [fn], depth, shared);
    const put = helperFills(mod, parent as Ast.CallExpression, fn, node, label, typedBy, whole ? member : undefined);
    if (put) {
      if (typeof put === 'string') f.heldWhy ??= put;
      else filled.push(...put);
      return true;
    }
  }
  return false;
}

/**
 * The list kept in something else (`by.set('a', rows)`, `lists.push(rows)`, `useRef(rows)`): what is put into it there
 * (`by.get('a')!.push(todo)`) goes into it. What is put into the other itself does not.
 */
function fillKept(mod: ModuleAnalysis, f: FillSearch, node: Ast.Node, call: Ast.CallExpression, depth: number): void {
  const inside = new FillSearch(f.label, undefined, undefined);
  for (const id of f.scanned) inside.scanned.add(id);
  // The seed of a reduce is the first parameter of its callback (`todos.reduce((all, todo) => { all.push(todo); return all; }, rows)`).
  const seeded = seedOf(mod, call, node);
  const carried = seeded && mod.checker.getSymbolAtLocation(seeded);
  if (carried && !f.scanned.has(carried.id)) fillScan(mod, f, seeded, carried, depth + 1);
  const keeper = keeperOf(mod, call);
  const symbol = keeper && mod.checker.getSymbolAtLocation(keeper);
  if (symbol && !inside.scanned.has(symbol.id)) fillScan(mod, inside, keeper, symbol, depth + 1, true);
  if (!keeper) keptByHook(mod, call, depth, {
    put: (current) => fillUse(mod, inside, current, depth + 1),
    held: (binding, kept) => fillScan(mod, inside, binding, kept, depth + 1),
    hidden: () => undefined,
  });
  f.filled.push(...inside.filled);
}

/** The list given back by a function it is passed to (`add(rows, todo).push(other)`): the call is one more name for it. */
function fillBack(mod: ModuleAnalysis, f: FillSearch, node: Ast.Node, call: Ast.CallExpression, fns: readonly FnNode[], depth: number, shared: boolean): void {
  const index = call.arguments.findIndex((arg) => same(arg, node));
  if (index < 0 || (f.member && node.kind === mod.kind.Identifier) || depth >= 8 || !fns.some((fn) => givesBack(mod, fn, index))) return;
  const back = outermost(mod, call);
  if (back.parent?.kind !== mod.kind.ExpressionStatement) fillUse(mod, f, back, depth + 1, shared);
}

/** What one search of `fillsOf` has found so far, as it follows the uses of a container. */
class FillSearch {
  readonly filled: Ast.Node[] = [];
  escape: Ast.Node | undefined;
  // (A package's object returned: where it goes, its methods may put other data in, whether or not anything is put in here.)
  returned: Ast.Node | undefined;
  // (A package's object given data some other way than as what it holds: `from(() => rows)`, `group().add(row)`.)
  hiddenBy: Ast.Node | undefined;
  heldWhy: string | undefined;
  /** The bindings whose uses are looked at already (`a = b; b = a`). */
  readonly scanned = new Set<number>();
  readonly label: string;
  readonly member: string | undefined;
  readonly typedBy: readonly Sync.Type[] | undefined;

  constructor(label: string, member: string | undefined, typedBy: readonly Sync.Type[] | undefined) {
    this.label = label;
    this.member = member;
    this.typedBy = typedBy;
  }
}
