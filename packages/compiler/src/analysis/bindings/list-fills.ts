/**
 * Lists, Maps and records filled after they are made: which statements and calls put data in (`fillsOf`), in this
 * module or another.
 */
import type { CallLike, Value } from '../analysis-types.ts';
import { CYCLE, EMPTY } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { FILLER_CALLS, isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { ContainerPuts } from './container-puts.ts';

export abstract class ListFills extends ContainerPuts {
  private fillerNames: Set<string> | undefined;
  /** See `namesGiven`. */
  private givenNames: Set<string> | undefined;
  private fillSearches = new Map<string, 'none' | 'local' | 'references'>();
  /**
   * What `fillsOf` took as put into a package's object it follows (see `checkPackageFills`), with the call that made the
   * object, whose keys are read of it too (see `filledKeys`).
   */
  protected readonly packageFills = new Map<string, Ast.Node | undefined>();
  /** The call that made the package's object whose fills `fillsOf` is finding. */
  private fillMadeBy: Ast.Node | undefined;
  private readonly takenIn = new Map<string, 'direct' | 'hidden' | 'none'>();
  /** `useMemo(() => value, deps)`: the value its factory returns, when it returns one expression (in `RowTypes`). */
  protected abstract memoValue(call: Ast.CallExpression): Ast.Node | undefined;
  /** Whether what a call or element runs is a package's code: a function declared in a package (not the language's, as `Object.keys` or `list.push`, nor the generated module's or the runtime's, as a `useAction()` run), or a package's component (`tagComponent`) (in `ReturnedItems`). */
  protected abstract packageCode(node: CallLike): boolean;
  /** How to keep schema data across renders without storing it (in `SelectedTypes`). */
  protected abstract storageHint(): string;
  /** Whether a type is built from a type parameter: it, a type or alias applied to it, `keyof` it, a list of it (in `RowTypes`). */
  protected abstract typeMentions(type: Sync.Type, parameter: number, depth: number): boolean;
  /** Whether a node is the list of dependencies of a React hook (`useEffect(fn, [a, b])`), which React compares and never calls (in `HeldState`). */
  protected abstract isDependencyList(node: Ast.Node | undefined): boolean;

  /**
   * A list, `Map` or `Set` the code makes (`const byId = new Map()`) with what is put into
   * it afterwards: `push`, `unshift`, `splice`, `set` and `add` on the binding add what
   * they are given to what reads of it select on. Only while the binding is not handed
   * to project code or kept somewhere else, which could put more in: then it cannot be
   * traced, and the error says where it goes.
   */
  protected withFills(value: Value, name: Ast.Node, initializer: Ast.Node): Value {
    const k = this.kind;
    if (name.kind !== k.Identifier) return value;
    const label = (name as Ast.Identifier).text;
    const inner = this.skipOuter(initializer);
    // `const acc = { open: [], done: [] }`: each list in it is filled through `acc.open`.
    if (inner.kind === k.ObjectLiteralExpression && (inner as Ast.ObjectLiteralExpression).properties.length && value.members && !value.lazy) {
      let members: Map<string, readonly Ast.Node[]> | undefined;
      for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
        if (property.kind !== k.PropertyAssignment || !this.isContainer((property as Ast.PropertyAssignment).initializer)) continue;
        const member = this.nameOfProperty(property.name!);
        if (!member) continue;
        const fills = this.fillsOf(name as Ast.Identifier, `${label}.${member}`, member);
        if (!fills?.length) continue;
        if (typeof fills === 'string') return { targets: EMPTY.targets, why: fills };
        const filled: Map<string, readonly Ast.Node[]> = members ??= new Map(value.members);
        filled.set(member, [...(filled.get(member) ?? []), ...fills]);
      }
      return members ? { ...value, members } : value;
    }
    // `const box = createBox(rows)`, `const fuse = new Fuse(rows)`: a package's object made of the data, filled through its
    // methods that take what it holds (`box.add(row)`, `fuse.setCollection(rows)`).
    const typedBy = this.packageContainer(initializer, name);
    if (typedBy) {
      // (Made of rows that are not followed into it, `new Imported(rows)` where the class is not found: as it is, said. Not
      // options beside no rows, `new MiniSearch<Todo>({ fields: ['text'] })`, at a position that takes none of what it holds.)
      const args = (this.makingCall(initializer) as Ast.CallExpression).arguments ?? [];
      const { TypeFlags } = this.host.backend.sync;
      if (!value.targets.length && args.some((arg) => {
        const expected = this.checker.getContextualType(arg as Ast.Expression);
        if (expected && !(expected.flags & (TypeFlags.Any | TypeFlags.Unknown)) && this.takesIn(expected, typedBy, true, 0) === 'none') return false;
        const given = this.resolve(arg);
        return given === CYCLE || given.targets.length > 0 || !!given.why || !!given.members || !!given.lazy || !!given.param;
      })) return value;
      const outer = this.fillMadeBy;
      this.fillMadeBy = initializer;
      const own = this.fillsOf(name as Ast.Identifier, label, undefined, false, typedBy);
      this.fillMadeBy = outer;
      if (typeof own === 'string') return { targets: EMPTY.targets, why: own };
      const shared = this.sharedFills(args, name, label);
      if (typeof shared === 'string') return { targets: EMPTY.targets, why: shared };
      const fills = [...own ?? [], ...shared];
      if (!fills.length) return value;
      return this.mergeLost([value, this.union(fills)]);
    }
    if (!this.isContainer(initializer) && !this.filledHere(name as Ast.Identifier)) return value;
    // Typed to hold schema data and holding none where it is made: what is put in elsewhere is why it cannot be read.
    const fills = this.fillsOf(name as Ast.Identifier, label) ??
      (this.isEmptyContainer(inner) && !value.targets.length && !value.why && this.carriedAt(name).length ? this.fillsOf(name as Ast.Identifier, label, undefined, true) : undefined);
    if (!fills?.length) {
      // `const all = [...connection.edges]; all.push(cached)` in a generic function: also what nothing follows to its caller.
      const other = value.param && fills ? this.syntacticPuts(name as Ast.Identifier, undefined).find((node) => !this.primitiveOnly(node)) : undefined;
      return other ? { targets: EMPTY.targets, why: `"${label}" also holds "${this.shortText(other)}" (line ${this.lineOf(other)}), a value the compiler cannot follow` } : value;
    }
    if (typeof fills === 'string') return { targets: EMPTY.targets, why: fills };
    const put = this.union(fills);
    // `for (const edge of connection.edges) nodes.push(edge.node)` in a generic function: a list of what its caller passes.
    if (put.param && this.isEmptyLiteral(inner)) return put;
    // (`{}` has no members of its own: what it holds is what is put in.)
    const merged = this.mergeLost([this.isEmptyLiteral(inner) ? EMPTY : value, put]);
    // What is put in is read out of the container itself (`m.set(key, [...(m.get(key) ?? []), todo])`): the other fills say what it holds.
    if (!merged.targets.length && !merged.why && !merged.members && !merged.lazy && fills.some((node) => this.resolve(node) === CYCLE)) return CYCLE;
    // A list of objects the code makes (`rows.push({ todo })`): each item has their members.
    return (put.members || put.lazy) && this.facts.isArray(this.withoutNullishType(this.typeAt(name)))
      ? { ...merged, page: true } : merged;
  }

  /**
   * A binding of a list, Map, Set or record the code gets some other way than by writing it out (`todos.filter(...)`,
   * `copyOf(todos)`, `useMemo(() => [...todos], [todos])`), typed so that it can be filled, where the module puts something
   * into one of its name. (What else may read it, `putElsewhere` in package-forms.ts says.)
   */
  private filledHere(name: Ast.Identifier): boolean {
    const key = name.text + '\0';
    let search = this.fillSearches.get(key);
    if (!search) this.fillSearches.set(key, search = this.fillSearch(name.text, undefined));
    if (search !== 'none' && this.syntacticPuts(name, undefined).length > 0) return this.isFillableType(this.typeAt(name));
    return this.handedTo(name.text).length > 0 && this.isFillableType(this.typeAt(name)) && this.filledElsewhere(name.text, undefined);
  }

  /** A type its values can be put into: `isContainerType`, not a readonly one. */
  protected isFillableType(type: Sync.Type): boolean {
    const base = this.withoutNullishType(type);
    return this.isContainerType(base) && !/^Readonly/.test(base.getSymbol()?.name ?? '');
  }

  /**
   * The call that makes what a binding is given (`createBox(rows)`): through `await` (the object the promise gives) and
   * `useMemo(() => createBox(rows), [rows])` (the object React keeps for the component, made by the function it is given).
   */
  protected makingCall(initializer: Ast.Node): Ast.Node {
    const k = this.kind;
    let inner = this.skipOuter(initializer);
    const memo = inner.kind === k.CallExpression ? this.memoValue(inner as Ast.CallExpression) : undefined;
    if (memo) inner = this.skipOuter(memo);
    if (inner.kind === k.AwaitExpression) inner = this.skipOuter((inner as Ast.AwaitExpression).expression);
    return inner;
  }

  /**
   * The types a package's object held in a `const` holds of the data it is made of (`createBox(rows)`, `new Fuse(rows)`:
   * `Todo` of `Box<Todo>`), where its methods that take one of them put more in (see `fillsOf`). Undefined for anything
   * else: a value the project makes, a package's value whose type arguments hold no schema data, or one the module holds.
   */
  private packageContainer(initializer: Ast.Node, name: Ast.Node): readonly Sync.Type[] | undefined {
    const k = this.kind;
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    const inner = this.makingCall(initializer);
    // (`Reflect.construct(Bag, [rows])`: the language's call, the package's object.)
    const reflected = inner.kind === k.CallExpression && this.text(this.skipOuter((inner as Ast.CallExpression).expression)) === 'Reflect.construct';
    // (A `let` too: what it is set to later is followed with its writes, and what is put into either counts.)
    if ((inner.kind !== k.CallExpression && inner.kind !== k.NewExpression) || name.kind !== k.Identifier || name.parent?.kind !== k.VariableDeclaration ||
        !(reflected || this.packageCode(inner as CallLike))) return undefined;
    // (In a function: one the module holds keeps data across renders and queries, which is said where it is read.)
    let scope: Ast.Node | undefined = name.parent;
    while (scope && !this.isFnNode(scope)) scope = scope.parent;
    if (!scope) return undefined;
    // (A hook's: kept across renders, see `stateHook`.)
    const callee = this.nameNodeOf((inner as Ast.CallExpression).expression);
    if (callee?.kind === k.Identifier && /^use[A-Z]/.test((callee as Ast.Identifier).text)) return undefined;
    // (As written: `Reflect.construct(Bag, [rows]) as Bag<Todo>` is a Bag of them.)
    const type = this.withoutNullish(this.typeAt(initializer));
    if (!(type.flags & TypeFlags.Object) || !((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) || this.isContainerType(type) ||
        this.checker.isTupleType(type)) return undefined;
    const held = this.facts.typeArguments(type).filter((argument) => this.facts.direct(this.withoutNullish(argument)).length > 0 || this.heldTypenames(argument).length > 0);
    // (One that takes what it holds: a list, a Map or a promise of rows is not filled through its methods here.)
    return held.length && this.takesIn(type, held, false, 0) !== 'none' ? held : undefined;
  }

  /**
   * How a value of `type` may carry one of `types` into what it is handed to (`positive`) or out of it: 'direct' where
   * it is one, or a list or union of them (`add(row: T)`, `reset(rows: readonly T[])`); 'hidden' where one comes through
   * a function's result or a property (`from(get: () => T[])`, `merge(other: Box<T>)`, `{ rows: T[] }`); 'none' where
   * it only comes out (`each(visit: (row: T) => void)`: a callback given rows reads them).
   */
  protected takesIn(type: Sync.Type, types: readonly Sync.Type[], positive: boolean, depth: number, seen?: Set<string>): 'direct' | 'hidden' | 'none' {
    const { TypeFlags, SignatureKind } = this.host.backend.sync;
    // (Asked again of the same types from the top: the answer it gave.)
    if (!seen) {
      const asked = `${type.id}:${positive}:${types.map((each) => each.id).join(',')}`;
      let answer = this.takenIn.get(asked);
      if (answer === undefined) this.takenIn.set(asked, answer = this.takesIn(type, types, positive, depth, new Set()));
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
      return strongest((type as Sync.UnionOrIntersectionType).getTypes().map((member) => this.takesIn(member, types, positive, depth + 1, seen)));
    }
    // A method's own type parameter takes what its constraint does (`addNamed<U extends T & { text: string }>(item: U)`).
    if (type.isTypeParameter()) {
      const constraint = this.checker.getBaseConstraintOfType(type);
      return constraint && constraint.id !== type.id ? this.takesIn(constraint, types, positive, depth + 1, seen) : 'none';
    }
    if (!(type.flags & TypeFlags.Object)) return 'none';
    if (this.facts.isArray(type) || this.checker.isTupleType(type)) {
      const held = strongest(this.facts.typeArguments(type).map((element) => this.takesIn(element, types, positive, depth + 1, seen)));
      // A list that can be changed (`T[]`, not `readonly T[]`) handed to a callback as its own parameter takes in what it
      // holds (`update((items) => items.push(todo))`). (Deeper, `info.rows` of what a renderer is given, it is read.)
      if (held === 'none' && !positive && depth <= 1 && type.getSymbol()?.name === 'Array' &&
          this.facts.typeArguments(type).some((element) => this.takesIn(element, types, true, depth + 1, seen) !== 'none')) return 'hidden';
      return held;
    }
    for (const kind of [SignatureKind.Call, SignatureKind.Construct]) {
      for (const signature of this.checker.getSignaturesOfType(type, kind)) {
        if (this.takesIn(this.checker.getReturnTypeOfSignature(signature), types, positive, depth + 1, seen) !== 'none') return 'hidden';
        for (let index = 0; index < signature.getParameters().length; index++) {
          if (this.takesIn(this.facts.parameterType(signature, index), types, !positive, depth + 1, seen) !== 'none') return 'hidden';
        }
      }
    }
    for (const property of this.checker.getPropertiesOfType(type)) {
      if (this.takesIn(this.checker.getTypeOfSymbol(property), types, positive, depth + 1, seen) !== 'none') return 'hidden';
    }
    return 'none';
  }

  /**
   * What other package objects made of the same list as this one (`const a = store(list); const b = store(list)`) put in:
   * one may keep the list it is given and put into it, so what goes into `b` may come out of `a`. Why not, where the
   * other is not held in a `const` of a function (`store(list).add(todo)`).
   */
  private sharedFills(args: readonly Ast.Node[], name: Ast.Node, label: string): Ast.Node[] | string {
    const k = this.kind;
    const out: Ast.Node[] = [];
    for (const arg of args) {
      const list = this.skipOuter(arg);
      const symbol = list.kind === k.Identifier ? this.checker.getSymbolAtLocation(list) : undefined;
      if (!symbol) continue;
      for (const handle of this.referencesTo(symbol)) {
        const reference = handle.resolve();
        if (!reference || same(reference, list)) continue;
        let at = reference;
        while (at.parent && (at.parent.kind === k.ParenthesizedExpression || at.parent.kind === k.NonNullExpression || at.parent.kind === k.AsExpression)) at = at.parent;
        const made = at.parent;
        if (!made || (made.kind !== k.CallExpression && made.kind !== k.NewExpression) || !(made as Ast.CallExpression).arguments?.some((given) => same(given, at)) ||
            !this.packageCode(made as CallLike)) continue;
        const typedBy = this.facts.typeArguments(this.withoutNullish(this.typeAt(made)));
        if (!typedBy.length || this.takesIn(this.withoutNullish(this.typeAt(made)), typedBy, false, 0) === 'none') continue;
        let outer: Ast.Node = made;
        while (outer.parent && (outer.parent.kind === k.ParenthesizedExpression || outer.parent.kind === k.NonNullExpression || outer.parent.kind === k.AsExpression)) outer = outer.parent;
        const held = outer.parent?.kind === k.VariableDeclaration && same((outer.parent as Ast.VariableDeclaration).initializer, outer) ? (outer.parent as Ast.VariableDeclaration).name : undefined;
        const kept = held && !same(held, name) ? this.packageContainer(made, held) : undefined;
        if (!kept) {
          return `"${label}" is made of "${this.text(list)}", which is also given to "${this.shortText(made)}" at line ${this.lineOf(made)}, and what that puts into it ` +
            `is not followed. Make "${label}" of a copy ([...${this.text(list)}]), or put the data in through "${label}" alone`;
        }
        const madeBy = this.fillMadeBy;
        this.fillMadeBy = made;
        const fills = this.fillsOf(held as Ast.Identifier, this.text(held!), undefined, false, kept);
        this.fillMadeBy = madeBy;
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
  protected checkPackageFills(calls: readonly CallLike[]): void {
    const k = this.kind;
    const { SignatureKind } = this.host.backend.sync;
    for (const call of calls) {
      if (call.kind !== k.CallExpression || call.getSourceFile().fileName !== this.file) continue;
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      if (callee.kind !== k.PropertyAccessExpression || !this.packageCode(call)) continue;
      const receiver = this.withoutNullish(this.typeAt((callee as Ast.PropertyAccessExpression).expression));
      if (!(receiver.flags & this.host.backend.sync.TypeFlags.Object) || this.isContainerType(receiver) || this.checker.isTupleType(receiver)) continue;
      const held = this.facts.typeArguments(receiver).filter((argument) => this.facts.direct(this.withoutNullish(argument)).length > 0 || this.heldTypenames(argument).length > 0);
      if (!held.length) continue;
      // (A method whose result holds what the object does, `_(todos).sortBy('text')`, hands what it is given on in it: followed there.)
      const mentions = (type: Sync.Type, depth: number): boolean => held.some((each) => each.id === type.id) || (depth < 3 &&
        (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection ? (type as Sync.UnionOrIntersectionType).getTypes().some((member) => mentions(member, depth + 1))
          : this.facts.typeArguments(type).some((argument) => mentions(argument, depth + 1))));
      if (mentions(this.withoutNullish(this.typeAt(call)), 0)) continue;
      const signatures = this.checker.getSignaturesOfType(this.withoutNullish(this.typeAt(callee)), SignatureKind.Call);
      (call as Ast.CallExpression).arguments.forEach((arg, index) => {
        if (this.packageFills.has(keyOf(arg))) return;
        const ways = signatures.map((signature) => this.takesIn(this.facts.parameterType(signature, index), held, true, 0));
        const given = arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg;
        const data = ways.includes('direct') ? this.carriedAt(given) : ways.includes('hidden') ? ['schema'] : [];
        if (!data.length) return;
        // (Followed where it is made: what is put in here is counted when what holds it is resolved.)
        let root: Ast.Node = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
        while (root.kind === k.PropertyAccessExpression) root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
        if (root.kind === k.Identifier) this.resolve(root);
        if (this.packageFills.has(keyOf(arg))) return;
        // (The method puts it into another argument that holds such rows and is not itself put in, `adapter.addOne(state,
        // row)` of Redux Toolkit: that one holds it, not the object the method is called on.)
        const into = (call as Ast.CallExpression).arguments.find((other, at) => at !== index && other.kind !== k.SpreadElement &&
          held.some((each) => this.typeMentions(this.withoutNullish(this.typeAt(other)), each.id, 0)) &&
          signatures.every((signature) => this.takesIn(this.facts.parameterType(signature, at), held, true, 0) === 'none'));
        if (into) {
          const holder = this.text(into);
          this.report('error', codes.slotNotTraceable, given,
            `Cannot see what reads the ${data.join(' | ')} data "${this.text(callee)}" puts into "${holder}" here: "${holder}" is not an object this function makes ` +
            `and keeps in a variable, and reads of what is put into it cannot be followed back to here. Make it and fill it in the function that reads it, or ${this.storageHint()}`,
            { recipe: 'keep-the-id' });
          return;
        }
        const target = this.text((callee as Ast.PropertyAccessExpression).expression);
        this.report('error', codes.slotNotTraceable, given,
          `Cannot see what reads the ${data.join(' | ')} data put into "${target}" here: "${target}" is not an object this function makes with the package's call and ` +
          `keeps in a variable, and reads of what is put into it cannot be followed back to here. Make it and fill it in the function that reads it, or ${this.storageHint()}`,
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
  private keptByHook(call: Ast.CallExpression, depth: number, to: { put(current: Ast.Node): void; held(binding: Ast.Node, symbol: Sync.Symbol): void; hidden(at: Ast.Node): void }): boolean {
    const k = this.kind;
    if (depth >= 8) return false;
    const hook = this.hookName(call.expression);
    if ((hook !== 'useRef' && hook !== 'useState') || !this.isExternalCall(call)) return false;
    let made: Ast.Node = call;
    while (made.parent && (made.parent.kind === k.ParenthesizedExpression || made.parent.kind === k.NonNullExpression || made.parent.kind === k.AsExpression ||
      made.parent.kind === k.SatisfiesExpression)) made = made.parent;
    const declaration = made.parent;
    if (declaration?.kind !== k.VariableDeclaration || !same((declaration as Ast.VariableDeclaration).initializer, made)) return false;
    const bound = (declaration as Ast.VariableDeclaration).name;
    const outer = (at: Ast.Node) => {
      let node = at;
      while (node.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.NonNullExpression || node.parent.kind === k.AsExpression ||
        node.parent.kind === k.SatisfiesExpression)) node = node.parent;
      return node;
    };
    if (hook === 'useRef' && bound.kind === k.Identifier) {
      const ref = this.checker.getSymbolAtLocation(bound);
      if (!ref) return false;
      for (const handle of this.referencesTo(ref)) {
        const reference = handle.resolve();
        if (!reference || same(reference, bound)) continue;
        const at = outer(reference);
        const access = at.parent;
        if (access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, at) && (access as Ast.PropertyAccessExpression).name.text === 'current') {
          // (Set to another object, `ref.current = other`: that one is the ref's from then on, and this one holds what it did.)
          const current = outer(access);
          const set = current.parent;
          if (!(set && this.isAssignment(set) && same(set.left, current))) to.put(current);
        } else if (!this.isDependencyList(access)) to.hidden(call);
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
      const held = firstName && this.checker.getSymbolAtLocation(firstName);
      if (held) to.held(firstName, held);
      return true;
    }
    return false;
  }

  /**
   * The names some binding of the module has that is not made where it is declared (a parameter, `for (const rows of lists)`, a
   * pattern, `const rows = box.rows`): it may be a list another binding of the same name holds. By the syntax alone.
   */
  private namesGiven(): ReadonlySet<string> {
    if (this.givenNames) return this.givenNames;
    const k = this.kind;
    const names = this.givenNames = new Set<string>();
    const visit = (node: Ast.Node): void => {
      const { name, initializer } = node as Ast.VariableDeclaration;
      if ((node.kind === k.Parameter || node.kind === k.BindingElement || node.kind === k.VariableDeclaration) && name?.kind === k.Identifier) {
        const made = node.kind === k.VariableDeclaration && initializer ? this.skipOuter(initializer).kind : undefined;
        if (made !== k.ArrayLiteralExpression && made !== k.ObjectLiteralExpression && made !== k.NewExpression) names.add((name as Ast.Identifier).text);
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    return names;
  }

  /** This filter only inspects the source text. Bindings with the same spelling
   * share it; their actual writes are still resolved in their own lexical scopes. */
  private fillSearch(name: string, member: string | undefined): 'none' | 'local' | 'references' {
    const escaped = name.replaceAll('$', '\\$');
    // A cheap filter before asking the checker for references: the module puts something into it
    // (`list.push(...)`, `(open ? a : b).push(...)`, `acc.open.push(...)`, `list[i] = ...`), or names it again (`const out = list`).
    const text = this.sourceFile.text;
    const path = member ? `\\s*\\.\\s*${member.replaceAll('$', '\\$')}` : '';
    // Its lists taken out, where they may be filled (`m.values()`, `m.forEach(...)`, `Object.values(m)`, `for (... of m)`, `[...m]`), or it handed to a function.
    const takenOutText = new RegExp(`(^|[^\\w$])${escaped}\\s*\\.\\s*(values|entries|forEach|map|flatMap|filter|find|findLast|some|every|reduce|reduceRight|at|pop|shift)\\s*\\(|` +
      `(\\bof\\s+|\\.\\.\\.\\s*|[(,]\\s*)${escaped}\\s*[),\\]]`);
    // (Only where something else is filled: a list taken out, or a function given it.)
    let elsewhere = false;
    if (!member && takenOutText.test(text)) {
      this.fillerNames ??= new Set(Array.from(text.matchAll(FILLER_CALLS), (match) => match[1]!));
      // (Also something else of the same name: `function add(items, todo) { items.push(todo); }`, given another `items`.)
      elsewhere = this.fillerNames.size > (this.fillerNames.has(name) ? 1 : 0) || (this.fillerNames.has(name) && this.namesGiven().has(name));
    }
    // Copied (`new Map(groups)`): the copy holds the same lists, and may be filled however it is named.
    const copied = !member && new RegExp(`new\\s+(Map|Set|WeakMap|WeakSet|Array)\\s*(<[^(]*>)?\\s*\\(\\s*${escaped}\\s*[,)]`).test(text);
    // A member's list named again (`const out = acc.open`): found through the checker (see `fillsOf`).
    const aliased = !!member && new RegExp(`=\\s*${escaped}${path}\\s*[;\\n]`).test(text);
    if (!new RegExp(`(^|[^\\w$])${escaped}${path}\\s*(:[^;)]*)?(\\)\\s*)?([!?]?\\s*\\.\\s*(push|unshift|splice|fill|set|add)\\s*\\(|\\[[^\\]]*\\]\\s*(\\?\\?|\\|\\||&&)?=[^=])`).test(text) &&
        (member || !new RegExp(`=\\s*${escaped}\\s*[;\\n]`).test(text)) && !aliased &&
        // A list kept in it, filled where it is read by key (`m.get(key)!.push(todo)`, `(rec[key] ??= []).push(todo)`).
        (member || !new RegExp(`(^|[^\\w$])${escaped}\\s*(\\[|\\.\\s*get\\s*\\(|[!?]?\\s*\\.\\s*[\\w$]+\\s*([!?]?\\s*\\.\\s*(push|unshift|splice|fill|set|add)\\s*\\(|(\\?\\?|\\|\\|)=))`).test(text)) &&
        // Its member filled through a key computed where it is filled (`groups[todo.done ? 'a' : 'b'].push(todo)`).
        !(member && new RegExp(`(^|[^\\w$])${escaped}\\s*\\[[^\\]]*\\]\\s*\\.\\s*(push|unshift|splice|fill|set|add)\\s*\\(`).test(text)) &&
        !elsewhere && !copied) return 'none';
    return elsewhere || copied || aliased ? 'references' : 'local';
  }

  /**
   * What the code puts into a container it makes (`list.push(todo)`, `list[i] = todo`,
   * `map.set(key, todo)`), through its name, a `const` that names it again, or, with
   * `member`, a property of the object it is made in (`acc.open.push(todo)`). Undefined
   * when nothing put in may be schema data; why not, when it is handed to code that may
   * put other data in.
   */
  protected fillsOf(name: Ast.Identifier, label: string, member?: string, force = false, typedBy?: readonly Sync.Type[]): Ast.Node[] | string | undefined {
    const k = this.kind;
    const key = name.text + '\0' + (member ?? '');
    let search = force || typedBy ? 'references' as const : this.fillSearches.get(key);
    if (!search) {
      search = this.fillSearch(name.text, member);
      this.fillSearches.set(key, search);
    }
    if (search !== 'references' && this.filledElsewhere(name.text, member)) search = 'references';
    if (search === 'none') return undefined;
    // Without asking the checker: what is put in through the names it has in its scope. Values that are
    // not schema data (`out.push(value * 2)`) leave the binding as it is.
    // (Nothing put in at all: undefined, as when the filter above fails, so a list handed on before it is filled is still found.)
    if (search === 'local') {
      const syntactic = this.syntacticPuts(name, member);
      if (!syntactic.some((node) => {
        const put = this.resolve(node.kind === k.SpreadElement ? (node as Ast.SpreadElement).expression : node);
        return put === CYCLE || put.targets.length > 0 || !!put.why || !!put.members || !!put.lazy || !!put.param;
      })) return syntactic.length ? [] : undefined;
    }
    const symbol = this.checker.getSymbolAtLocation(name);
    if (!symbol) return undefined;
    const f = new FillSearch(label, member, typedBy);
    this.fillScan(f, name, symbol, 0);
    const { filled, escape, returned, hiddenBy, heldWhy } = f;
    if (heldWhy) return heldWhy;
    if (hiddenBy) {
      return `"${label}" is given data at line ${this.lineOf(hiddenBy)} ("${this.shortText(hiddenBy)}") in a way the compiler does not follow: through a function, ` +
        'code out of sight, or something it gives back. Put the data in where it is read, with a method that takes it as it is, or read the data you put in';
    }
    if (returned) {
      return `"${label}" is returned at line ${this.lineOf(returned)}, and where it goes its methods may put other data into it, which the compiler ` +
        'does not follow. Read it in the function that makes it, or return what is read of it';
    }
    const puts = filled.map((node) => (node.kind === k.SpreadElement ? (node as Ast.SpreadElement).expression : node));
    // Nothing put in is schema data (`out.push(value * 2)`): the binding is as it is.
    if (!puts.some((node) => {
      const put = this.resolve(node);
      return put === CYCLE || put.targets.length > 0 || !!put.why || !!put.members || !!put.lazy || !!put.param;
    })) {
      // Typed to hold schema data, and handed on before anything is put in (`fill(list, todo)`): that is where it may be filled.
      // (A package's object handed on: its methods may put data in where it goes.)
      if (typedBy && escape) {
        return `"${label}" is handed on at line ${this.lineOf(escape)} ("${this.shortText(escape.parent!.kind === k.ShorthandPropertyAssignment ? escape.parent!.parent! : escape.parent!)}"), ` +
          'where its methods may put data into it that the compiler does not follow. Fill it where it is read, with its methods that take the data, and pass on what is read of it';
      }
      if (!force || !escape) return undefined;
      const nested = this.nestedReduce(label, escape);
      if (nested) return nested;
      return `"${label}" is handed on at line ${this.lineOf(escape)} ("${this.shortText(escape.parent!.kind === k.ShorthandPropertyAssignment ? escape.parent!.parent! : escape.parent!)}"), where code may put schema data into it that the compiler does not follow. ` +
        this.fillAdvice(name, label, escape);
    }
    if (!escape) return puts;
    const nested = this.nestedReduce(label, escape);
    if (nested) return nested;
    return `"${label}" is filled at line ${this.lineOf(filled[0]!)}, and handed on at line ${this.lineOf(escape)} ("${this.shortText(escape.parent!.kind === k.ShorthandPropertyAssignment ? escape.parent!.parent! : escape.parent!)}"), ` +
      'where code may put other data into it. ' + (typedBy ? 'Fill it where it is read, with its methods that take the data, and pass on what is read of it' : this.fillAdvice(name, label, escape));
  }

  /** A node with the parentheses, `!`, `as` and `satisfies` around it. */
  private unwrapped(start: Ast.Node): Ast.Node {
    const k = this.kind;
    let node = start;
    while (node.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.NonNullExpression || node.parent.kind === k.AsExpression ||
      node.parent.kind === k.SatisfiesExpression)) node = node.parent;
    return node;
  }

  private fillPutBy(f: FillSearch, access: Ast.PropertyAccessExpression): void {
    const k = this.kind;
    const { label, typedBy, filled } = f;
    const call = access.parent;
    const called = call?.kind === k.CallExpression && same((call as Ast.CallExpression).expression, access);
    // A package's object: what its method takes where its type is what the object holds (`add(doc: T)`, `reset(docs: T[])`).
    // Taken another way (`from(() => docs)`), or given back in something that takes more (`group()`, a builder's `this`,
    // a list of its own changed in place: `rows().push(doc)`, `items.push(doc)`), or a method taken off it (`box.add.bind(box)`,
    // `const f = box.add`), what goes in is not followed: handed on. (A property set, `box.items = rows`, is said where it is set.)
    if (typedBy) {
      if (called) {
        const signatures = this.checker.getSignaturesOfType(this.withoutNullish(this.typeAt(access)), this.host.backend.sync.SignatureKind.Call);
        (call as Ast.CallExpression).arguments.forEach((arg, index) => {
          const ways = signatures.map((signature) => this.takesIn(this.facts.parameterType(signature, index), typedBy, true, 0));
          if (ways.includes('direct')) filled.push(arg);
          else if (ways.includes('hidden')) f.hiddenBy ??= call;
          if (ways.some((way) => way !== 'none')) this.packageFills.set(keyOf(arg), this.fillMadeBy);
        });
      } else {
        const set = this.unwrapped(access).parent;
        if (set && this.isAssignment(set) && same(set.left, this.unwrapped(access))) return;
      }
      const at = called ? call! : access;
      const result = this.withoutNullish(this.typeAt(at));
      if (!this.facts.isArray(result) && !this.checker.isTupleType(result) && this.takesIn(result, typedBy, false, 0) !== 'none') f.hiddenBy ??= at;
      else if (this.facts.isArray(result) && this.takesIn(result, typedBy, true, 0) !== 'none') {
        const outer = this.unwrapped(at).parent;
        if (outer?.kind === k.PropertyAccessExpression && ['push', 'unshift', 'splice', 'fill', 'copyWithin'].includes((outer as Ast.PropertyAccessExpression).name.text) ||
            outer?.kind === k.ElementAccessExpression && outer.parent && this.isAssignment(outer.parent) && same(outer.parent.left, outer) ||
            outer?.kind === k.VariableDeclaration && (outer as Ast.VariableDeclaration).name.kind === k.Identifier && !this.isConstName((outer as Ast.VariableDeclaration).name)) {
          f.hiddenBy ??= at;
        } else if (outer?.kind === k.VariableDeclaration && (outer as Ast.VariableDeclaration).name.kind === k.Identifier) {
          // `const rows = helper.rows(); rows.push(doc)`: what goes into the list it gives back may go into it.
          const alias = this.checker.getSymbolAtLocation((outer as Ast.VariableDeclaration).name);
          if (alias && this.fillsOf((outer as Ast.VariableDeclaration).name as Ast.Identifier, label, undefined, true)) f.hiddenBy ??= at;
        }
      }
      return;
    }
    if (!called) return;
    const method = access.name.text;
    const args = (call as Ast.CallExpression).arguments;
    if (method === 'push' || method === 'unshift' || method === 'add') filled.push(...args);
    else if (method === 'splice') filled.push(...args.slice(2));
    else if (method === 'fill') filled.push(...args.slice(0, 1));
    // A Map's keys and values both: `[...map]` hands out pairs of them.
    else if (method === 'set') filled.push(...args.slice(0, 2));
  }

  // `shared`: a copy of it (`new Map(groups)`), which shares the lists in it but not itself: what is put into those
  // lists counts, and what is put into the copy itself (`copy.set(key, other)`) is the copy's alone.
  private fillScan(f: FillSearch, binding: Ast.Node, owner: Sync.Symbol, depth: number, shared = false): void {
    const k = this.kind;
    const { member } = f;
    for (const handle of this.referencesTo(owner)) {
      const reference = handle.resolve();
      if (!reference || same(reference, binding)) continue;
      let node = this.unwrapped(reference);
      if (member) {
        // Only `acc.open` puts into or hands on the list; `acc.done` is another, and `acc` handed on hands on all of them.
        const access = node.parent;
        if (access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, node)) {
          if ((access as Ast.PropertyAccessExpression).name.text !== member) continue;
          node = this.unwrapped(access);
        } else if (access?.kind === k.ElementAccessExpression && same((access as Ast.ElementAccessExpression).expression, node)) {
          // `groups[todo.done ? 'a' : 'b']` is this member's list when the key may name it, another's when it cannot;
          // written whole (`groups[key] = list`), it may be any.
          const outer = this.unwrapped(access).parent;
          const assigned = !!outer && this.isAssignment(outer) && same(this.skipOuter(outer.left), access);
          if (assigned) f.escape ??= node;
          else if (this.mayBeKey((access as Ast.ElementAccessExpression).argumentExpression, member)) this.fillUse(f, this.unwrapped(access), depth);
          continue;
        }
      }
      this.fillUse(f, node, depth, shared);
    }
  }

  // A list in it, or taken out of it, is the container's own: what is put into it is put into the container.
  private fillList(f: FillSearch, node: Ast.Node, depth: number): void {
    const k = this.kind;
    if (depth >= 8) f.escape ??= node;
    else if (node.kind === k.Identifier) {
      const alias = this.checker.getSymbolAtLocation(node);
      if (alias) this.fillScan(f, node, alias, depth + 1);
    } else if (node.kind === k.ArrayBindingPattern || node.kind === k.ObjectBindingPattern) {
      for (const element of (node as Ast.ArrayBindingPattern).elements) {
        const bound = element.kind === k.BindingElement ? (element as Ast.BindingElement).name : undefined;
        if (bound && this.isContainerType(this.typeAt(bound))) this.fillList(f, bound, depth);
      }
    } else this.fillUse(f, node, depth + 1);
  }

  private fillUse(f: FillSearch, start: Ast.Node, depth: number, shared = false): void {
    const k = this.kind;
    const { label, member, typedBy, filled } = f;
    let node = start;
    // Each list of it handed to a function of the project (`fill(todo, ...lists)`): handed on.
    const spread = node.parent?.kind === k.SpreadElement && node.parent.parent?.kind === k.CallExpression ? node.parent.parent as Ast.CallExpression : undefined;
    if (spread && !typedBy && this.holdsContainers(this.typeAt(node))) {
      const at = spread.arguments.findIndex((each) => same(each, node.parent));
      const put = this.calleeBodies(spread).flatMap((fn) => this.putsOf(fn, at))[0];
      if (put) f.heldWhy ??= `"${label}" is handed on at line ${this.lineOf(spread)} ("${this.shortText(spread)}"), where data is put into its lists at ${this.host.position(put.at)}, ` +
        `which the compiler does not follow through a rest parameter. Hand "${label}" itself to a parameter of its own, or fill it where it is read`;
      return;
    }
    if (!member && !typedBy) {
      // A list in it (`m.get(key)!.push(todo)`, `(rec[key] ??= []).push(todo)`, `const list = rec[key] ?? (rec[key] = [])`):
      // what is put into that list is put into it (what reads it hands out the lists' items too).
      const element = this.elementOfContainer(node, (at: Ast.Node) => this.unwrapped(at));
      // `rows[1] ??= todo`: put in where nothing was there.
      const place = node.parent?.kind === k.ElementAccessExpression || node.parent?.kind === k.PropertyAccessExpression ? this.unwrapped(node.parent) : undefined;
      if (!shared && element && place?.parent && this.isAssignment(place.parent) && same(place.parent.left, place) && this.keepsWhatIsSet(place.parent)) filled.push(place.parent.right);
      if (element) {
        let at = element;
        while (at.parent?.kind === k.ConditionalExpression && !same((at.parent as Ast.ConditionalExpression).condition, at)) at = this.unwrapped(at.parent);
        const up = at.parent;
        if (up?.kind === k.VariableDeclaration && same((up as Ast.VariableDeclaration).initializer, at) && (up as Ast.VariableDeclaration).name.kind === k.Identifier) {
          // (An item, `const selected = byId.get(id)`, is data: what is written into it is said there.)
          if (!this.facts.direct(this.withoutNullish(this.typeAt((up as Ast.VariableDeclaration).name))).length) this.fillList(f, (up as Ast.VariableDeclaration).name, depth);
        } else if (this.isContainerType(this.typeAt(at))) this.fillList(f, at, depth);
        else if (up?.kind === k.PropertyAccessExpression && same((up as Ast.PropertyAccessExpression).expression, at)) this.fillPutBy(f, up as Ast.PropertyAccessExpression);
        return;
      }
      // Lists taken out of it (`for (const list of m.values())`, `m.forEach((list) => ...)`, `Object.values(rec)`).
      const taken = this.takenOut(node, (at: Ast.Node) => this.unwrapped(at));
      if (taken) {
        for (const item of taken) this.fillList(f, item, depth);
        return;
      }
    }
    // `(open ? a : b).push(todo)`: either one is filled. (A package's object after a test, `return ok && box`: where the
    // whole goes, it goes.)
    const after = (at: Ast.Node) => !!typedBy && at.parent?.kind === k.BinaryExpression && same((at.parent as Ast.BinaryExpression).right, at) &&
      [k.AmpersandAmpersandToken, k.BarBarToken, k.QuestionQuestionToken].includes((at.parent as Ast.BinaryExpression).operatorToken.kind);
    while ((node.parent?.kind === k.ConditionalExpression && !same((node.parent as Ast.ConditionalExpression).condition, node)) || after(node)) node = this.unwrapped(node.parent!);
    const parent = node.parent;
    if (!parent) return;
    // A list of a hook's dependencies (`useEffect(() => ..., [box])`): React compares what is in it, nothing reads through it.
    if (this.isDependencyList(parent)) return;
    // Rendered, or a prop (`<List rows={open} />`): a component of the project that puts data into it is refused there.
    // So too in an object or a list written in the prop (`<Rows value={{ open, done }}>`).
    if (!typedBy) {
      let written: Ast.Node | undefined = parent;
      while (written && (written.kind === k.ShorthandPropertyAssignment || written.kind === k.PropertyAssignment || written.kind === k.ObjectLiteralExpression ||
        written.kind === k.ArrayLiteralExpression || this.isWrapper(written))) written = written.parent;
      if (written?.kind === k.JsxExpression || written?.kind === k.JsxSpreadAttribute) return;
    }
    if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, node)) {
      if (shared) return;
      // `rec.own = todo` on a record puts it in, as `rec[key] = todo` does.
      const outer = parent.parent;
      if (!member && outer && this.isAssignment(outer) && same(outer.left, parent) && this.keepsWhatIsSet(outer) && this.isRecordType(this.typeAt(node))) {
        filled.push(outer.right);
        return;
      }
      this.fillPutBy(f, parent as Ast.PropertyAccessExpression);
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
      const outer = parent.parent;
      if (!shared && outer && this.isAssignment(outer) && same(outer.left, parent) && this.keepsWhatIsSet(outer)) filled.push(outer.right);
      else if (typedBy) f.hiddenBy ??= parent;
      return;
    }
    // Assigned (`list = list.concat(todo)`): what it is assigned is followed with the binding's writes.
    if (this.isAssignment(parent) && same(parent.left, node)) return;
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
        this.skipOuterUp(parent.parent?.parent).kind === k.ReturnStatement) {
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
      const holder = literal && this.skipOuterUp(literal.parent);
      const property = this.nameOfProperty((parent as Ast.PropertyAssignment).name);
      if (literal?.kind === k.ObjectLiteralExpression && holder?.kind === k.VariableDeclaration && property &&
          same(this.skipOuter((holder as Ast.VariableDeclaration).initializer!), literal) &&
          (holder as Ast.VariableDeclaration).name.kind === k.Identifier && this.isConstName((holder as Ast.VariableDeclaration).name)) {
        const held = (holder as Ast.VariableDeclaration).name as Ast.Identifier;
        const through = this.fillsOf(held, `${held.text}.${property}`, property, false, typedBy);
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
      // acc.open`, the list itself.)
      if (member && declared.kind === k.Identifier && this.isConstName(declared) && depth < 8) {
        const through = this.fillsOf(declared as Ast.Identifier, label, undefined, true, typedBy);
        if (typeof through === 'string') f.heldWhy ??= through;
        else if (through) filled.push(...through);
        return;
      }
      const alias = !member && declared.kind === k.Identifier && this.isConstName(declared) ? this.checker.getSymbolAtLocation(declared) : undefined;
      if (alias && depth < 8) {
        this.fillScan(f, declared, alias, depth + 1, shared);
        return;
      }
    }
    // A copy (`const copy = new Map(groups)`, `new Map(groups).get(key)!.push(todo)`) holds the same lists: what is put
    // into them through it is put into these. What is put into the copy itself (`copy.set(key, other)`) is not (see `shared`).
    if (!member && parent.kind === k.NewExpression && this.isContainer(parent) && same((parent as Ast.NewExpression).arguments?.[0], node) && depth < 8) {
      // Held in a `let` too: what it holds later only adds.
      const copy = this.unwrapped(parent);
      const declared = copy.parent?.kind === k.VariableDeclaration && same((copy.parent as Ast.VariableDeclaration).initializer, copy) ? (copy.parent as Ast.VariableDeclaration).name : undefined;
      const alias = declared?.kind === k.Identifier ? this.checker.getSymbolAtLocation(declared) : undefined;
      if (alias) this.fillScan(f, declared!, alias, depth + 1, true);
      else this.fillUse(f, copy, depth + 1, true);
      return;
    }
    if (typedBy && parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node) && this.keptByHook(parent as Ast.CallExpression, depth, {
      put: (current) => this.fillUse(f, current, depth + 1),
      held: (binding, symbol) => this.fillScan(f, binding, symbol, depth + 1),
      hidden: (at) => { f.hiddenBy ??= at; },
    })) return;
    if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && !same((parent as Ast.CallExpression).expression, node)) {
      if (this.fillCall(f, node, parent)) return;
    }
    f.escape ??= node;
  }

  /** A call or `new` it is handed to (not the one it is the callee of): what the function puts in. True where that settles it. */
  private fillCall(f: FillSearch, node: Ast.Node, parent: Ast.Node): boolean {
    const k = this.kind;
    const { label, member, typedBy, filled } = f;
    // `Array.prototype.push.call(list, todo)`: a method run on it, which may put data in.
    const callee = this.skipOuter((parent as Ast.CallExpression).expression);
    // (The container itself, not the member filled.)
    const whole = node.kind === k.Identifier;
    const indirect = callee.kind === k.PropertyAccessExpression && ['call', 'apply'].includes((callee as Ast.PropertyAccessExpression).name.text);
    // `const add = flag ? addTodo : addOther; add(list, todo)`: what each function it may be puts in, not the one the
    // checker names; one the compiler cannot follow, or code that does not show what it puts in, hands it on.
    const values = !indirect && parent.kind === k.CallExpression ? this.valueCallees(parent as Ast.CallExpression) : undefined;
    if (values) {
      const fns = values.unknown || (member && whole) ? [] : values.fns.map((fn) => this.implementationOf(fn) ?? fn);
      const puts = fns.map((fn) => (fn.body ? this.helperFills(parent as Ast.CallExpression, fn, node, label, typedBy) : undefined));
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
    const declaration = this.signatureOf(parent as Ast.CallExpression).declaration;
    const fn = declaration && !isExternalPath(declaration.path) ? declaration.resolve() : undefined;
    if (!indirect && (!fn || (this.isFnNode(fn) && !fn.body))) {
      // A package's object handed to code out of sight with what it holds (`addAll(box, rows)`), or that gives it back or
      // keeps it (`useRef(box)`, `keep(box)`, `list.push(box)`): what goes into it there is not followed.
      if (typedBy) {
        const callee = this.skipOuter((parent as Ast.CallExpression).expression);
        const itself = [this.withoutNullish(this.typeAt(node))];
        if ((parent as Ast.CallExpression).arguments?.some((arg) => !same(arg, node) && this.takesIn(this.typeAt(arg), typedBy, true, 0) !== 'none') ||
            this.takesIn(this.typeAt(parent), itself, true, 0) !== 'none' ||
            (callee.kind === k.PropertyAccessExpression && this.takesIn(this.typeAt((callee as Ast.PropertyAccessExpression).expression), itself, true, 0) !== 'none')) f.hiddenBy ??= parent;
      }
      return true;
    }
    // A function of this module that fills it (`addTo(groups, key, todo)`): what it puts in, as this call passes it.
    if (!indirect && fn && this.isFnNode(fn) && parent.kind === k.CallExpression) {
      const put = this.helperFills(parent as Ast.CallExpression, fn, node, label, typedBy, whole ? member : undefined);
      if (put) {
        if (typeof put === 'string') f.heldWhy ??= put;
        else filled.push(...put);
        return true;
      }
    }
  return false;
  }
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
  readonly label: string;
  readonly member: string | undefined;
  readonly typedBy: readonly Sync.Type[] | undefined;

  constructor(label: string, member: string | undefined, typedBy: readonly Sync.Type[] | undefined) {
    this.label = label;
    this.member = member;
    this.typedBy = typedBy;
  }
}
