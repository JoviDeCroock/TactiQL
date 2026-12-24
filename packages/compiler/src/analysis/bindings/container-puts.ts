/**
 * What is put into a container and taken out of it again: elements, containers in containers, containers handed on,
 * and writes under a name.
 */
import type { FnNode } from '../analysis-types.ts';
import { CYCLE } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { NEW_LISTS, FILLERS, isExternalPath, ITEM_CALLBACKS, ONE_ITEM, RETURNS_RECEIVER, SAME_ITEMS } from '../builtins.ts';
import { same } from '../../shared/node-keys.ts';
import { Assignments } from './assignments.ts';

/** A call given a value of a name, and which argument it is (see `handedTo`). */
interface HandedCall {
  call: Ast.CallExpression;
  index: number;
}

export abstract class ContainerPuts extends Assignments {
  /** Functions whose fills of a parameter are being worked out (see `helperFills`). */
  private helpersFilling = new Set<FnNode>();
  /** See `handedTo` and `filledElsewhere`. */
  private callsHanding: Map<string, HandedCall[]> | undefined;
  private readonly filledByOthers = new Map<string, boolean>();
  /** What the code puts into a container it makes (`list.push(todo)`, `list[i] = todo`, `map.set(key, todo)`), through its name, a `const` that names it again, or, with `member`, a property of the object it is made in (`acc.open.push(todo)`) (in `ListFills`). */
  protected abstract fillsOf(name: Ast.Identifier, label: string, member?: string, force?: boolean, typedBy?: readonly Sync.Type[]): Ast.Node[] | string | undefined;

  /**
   * The accumulator of a reduce handed on as the seed of another reduce inside its callback (`todos.reduce((all, todo) =>
   * todo.comments()?.reduce((all, comment) => ..., all) ?? all, [])`): what to write instead, one list reduced once.
   */
  protected nestedReduce(label: string, escape: Ast.Node): string | undefined {
    const k = this.kind;
    let callback: Ast.Node | undefined = escape.parent;
    while (callback && !this.isFunctionLiteral(callback)) callback = callback.parent;
    const accumulator = callback && (callback as FnNode).parameters[0]?.name;
    if (accumulator?.kind !== k.Identifier || this.text(accumulator) !== label) return undefined;
    const outer = this.skipOuterUp(callback!.parent);
    const outerMember = outer.kind === k.CallExpression && same((outer as Ast.CallExpression).arguments[0], this.outermost(callback!))
      ? this.calleeMember((outer as Ast.CallExpression).expression) : undefined;
    if (!outerMember?.name?.startsWith('reduce') || !outerMember.receiver) return undefined;
    // The reduce inside the callback that is seeded with the accumulator.
    let inner: { call: Ast.CallExpression; receiver: Ast.Node } | undefined;
    const visit = (node: Ast.Node): void => {
      if (inner) return;
      if (node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const member = this.calleeMember(call.expression);
        const seed = call.arguments[1] && this.skipOuter(call.arguments[1]);
        if (member?.name?.startsWith('reduce') && member.receiver && seed?.kind === k.Identifier && this.text(seed) === label) {
          inner = { call, receiver: member.receiver };
          return;
        }
      }
      node.forEachChild(visit);
    };
    visit((callback as FnNode).body!);
    if (!inner) return undefined;
    const { call, receiver } = inner;
    const item = (callback as FnNode).parameters[1]?.name;
    const items = this.shortText(receiver);
    // `todo.comments()?.reduce(...)`: the list may be missing.
    const each = (call.expression as Ast.PropertyAccessExpression).questionDotToken ? `${items} ?? []` : items;
    const flat = item?.kind === k.Identifier
      ? `${this.shortText(outerMember.receiver)}.flatMap((${this.text(item)}) => ${each}).reduce(...)`
      : `list.flatMap((item) => ${each}).reduce(...)`;
    return `"${label}" is handed on at line ${this.lineOf(call)} as the seed of the reduce over "${items}" inside the ` +
      `reduce that fills it, and the compiler does not follow what that reduce puts into it. Make one list of the items first and ` +
      `reduce it once: ${flat}`;
  }

  /**
   * What to write instead of handing a container on: a callback written where its lists
   * are handed to it (`m.forEach((list) => list.push(todo))`), or the fill where it is read,
   * in the form its kind takes (`m.set(key, todo)`, `rec[key] = todo`).
   */
  protected fillAdvice(name: Ast.Node, label: string, escape: Ast.Node): string {
    const k = this.kind;
    if (escape.kind === k.CallExpression) {
      const callee = this.skipOuter((escape as Ast.CallExpression).expression);
      const callback = (escape as Ast.CallExpression).arguments.find((arg) => !this.isFunctionLiteral(this.skipOuter(arg)) &&
        this.checker.getSignaturesOfType(this.typeAt(arg), this.host.backend.sync.SignatureKind.Call).length > 0);
      if (callee.kind === k.PropertyAccessExpression && callback) {
        return `"${this.text(callback)}" is given its lists, and what it puts into them is not followed: write the function there, ` +
          `${this.text(callee)}((list) => list.push(todo)), or call it with each list and what to put in, ${this.text(callback)}(list, todo), when it is a function of this module that puts in only what it is given`;
      }
    }
    const type = this.withoutNullishType(this.typeAt(name));
    const kind = type.getSymbol()?.name ?? '';
    const { IndexKind } = this.host.backend.sync;
    const held = /Map$/.test(kind) ? this.facts.typeArguments(type)[1]
      : this.isRecordType(type) ? this.checker.getIndexTypeOfType(type, IndexKind.String) ?? this.checker.getIndexTypeOfType(type, IndexKind.Number) : undefined;
    const lists = !!held && this.facts.isList(this.withoutNullishType(held));
    const form = /Map$/.test(kind) ? (lists ? `${label}.set(key, [...(${label}.get(key) ?? []), todo])` : `${label}.set(key, todo)`)
      : /Set$/.test(kind) ? `${label}.add(todo)`
      : this.isRecordType(type) ? (lists ? `(${label}[key] ??= []).push(todo)` : `${label}[key] = todo`)
      : `${label}.push(todo)`;
    return `Fill it where it is read (${form}), and pass on what is read of it, or fill it in a function of this module given what it puts in (fill(${label}, todo))`;
  }

  /**
   * The expression standing for a list kept in a container (`m.get(key)`, `rec[key]`), past
   * what makes one when it is missing (`rec[key] ??= []`, `m.get(key) ?? []`,
   * `rec[key] ?? (rec[key] = [])`). Undefined when the container is not read by key, or the
   * element is assigned (`rec[key] = list`, a put of its own).
   */
  protected elementOfContainer(container: Ast.Node, unwrap: (node: Ast.Node) => Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    const parent = container.parent;
    let element: Ast.Node | undefined;
    if (parent?.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, container)) element = parent;
    else if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, container) &&
        (parent as Ast.PropertyAccessExpression).name.text === 'get' && parent.parent?.kind === k.CallExpression &&
        same((parent.parent as Ast.CallExpression).expression, parent)) element = parent.parent;
    // A record's list under a name (`rec.own.push(todo)`, `(rec.own ??= []).push(todo)`).
    else if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, container) &&
        !(parent.parent?.kind === k.CallExpression && same((parent.parent as Ast.CallExpression).expression, parent)) &&
        this.isRecordType(this.typeAt(container)) && this.isContainerType(this.typeAt(parent))) element = parent;
    if (!element) return undefined;
    let at = unwrap(element);
    for (;;) {
      const up = at.parent;
      if (!up || up.kind !== k.BinaryExpression || !same((up as Ast.BinaryExpression).left, at)) return at;
      const operator = (up as Ast.BinaryExpression).operatorToken.kind;
      if (operator === k.EqualsToken) return undefined;
      if (![k.QuestionQuestionToken, k.BarBarToken, k.QuestionQuestionEqualsToken, k.BarBarEqualsToken].includes(operator)) return at;
      at = unwrap(up);
    }
  }

  /**
   * The lists a container hands out where they may be filled (`for (const list of
   * m.values())`, `m.forEach((list) => ...)`, `Object.values(rec)`, `const [first] =
   * lists`): the bindings or expressions that are its lists, which are followed as it is.
   * Only items that are lists or collections themselves; a list of todos hands out
   * todos, which nothing fills. Undefined when `node` is not used this way.
   */
  protected takenOut(node: Ast.Node, unwrap: (node: Ast.Node) => Ast.Node): Ast.Node[] | undefined {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return undefined;
    const iterable = (expression: Ast.Node) => (this.holdsContainers(this.typeAt(expression)) ? [expression] : []);
    const item = (expression: Ast.Node) => (this.isContainerType(this.typeAt(expression)) ? [expression] : []);
    const bound = (name: Ast.Node) => (name.kind !== k.Identifier || this.isContainerType(this.typeAt(name)) ? [name] : []);
    // A function named elsewhere (`lists.forEach(fill)`) is not followed: it is where they may be filled.
    const parameter = (callback: Ast.Node | undefined, index: number, at: Ast.Node): Ast.Node[] => {
      const fn = callback && this.skipOuter(callback);
      if (!fn || !this.isFunctionLiteral(fn)) return iterable(node).length ? [at] : [];
      const declared = fn.parameters[index];
      return declared ? bound(declared.name) : [];
    };
    if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, node)) {
      const call = parent.parent;
      if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, parent)) return undefined;
      const method = (parent as Ast.PropertyAccessExpression).name.text;
      const args = (call as Ast.CallExpression).arguments;
      const result = unwrap(call);
      const out: Ast.Node[] = [];
      if (ITEM_CALLBACKS.has(method)) out.push(...parameter(args[0], 0, call));
      else if (method === 'reduce' || method === 'reduceRight') out.push(...parameter(args[0], 1, call));
      if (SAME_ITEMS.has(method)) out.push(...iterable(result));
      if (ONE_ITEM.has(method)) out.push(...item(result));
      return ITEM_CALLBACKS.has(method) || SAME_ITEMS.has(method) || ONE_ITEM.has(method) || method === 'reduce' || method === 'reduceRight' ? out : undefined;
    }
    // `Object.values(rec)`, `Object.entries(rec)`, `Array.from(m)`, `Array.from(m, ([key, list]) => ...)`.
    if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node)) {
      const callee = this.text(this.skipOuter((parent as Ast.CallExpression).expression));
      if (callee === 'Object.values' || callee === 'Object.entries' || (callee === 'Array.from' && (parent as Ast.CallExpression).arguments.length === 1)) {
        return iterable(unwrap(parent));
      }
      if (callee === 'Array.from') return parameter((parent as Ast.CallExpression).arguments[1], 0, parent);
      return undefined;
    }
    // `for (const list of lists)`, `for (const [key, list] of m)`.
    if (parent.kind === k.ForOfStatement && same((parent as Ast.ForOfStatement).expression, node)) {
      const initializer = (parent as Ast.ForOfStatement).initializer;
      if (initializer.kind === k.VariableDeclarationList) {
        const declared = (initializer as Ast.VariableDeclarationList).declarations[0];
        return declared ? bound(declared.name) : [];
      }
      return iterable(node).length ? [initializer] : [];
    }
    // `[...m.values()]`.
    if (parent.kind === k.SpreadElement && parent.parent?.kind === k.ArrayLiteralExpression) return iterable(unwrap(parent.parent));
    // `const [first] = lists`, `const { open } = rec`.
    if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node) &&
        ((parent as Ast.VariableDeclaration).name.kind === k.ArrayBindingPattern || (parent as Ast.VariableDeclaration).name.kind === k.ObjectBindingPattern)) {
      return [(parent as Ast.VariableDeclaration).name];
    }
    return undefined;
  }

  /** Whether values of a type are lists or collections the code can put into: an array, a `Map`, a `Set`, a record, or a tuple holding one. */
  protected isContainerType(type: Sync.Type, depth = 0): boolean {
    const { TypeFlags, SignatureKind } = this.host.backend.sync;
    const base = this.withoutNullishType(type);
    if (base.flags & TypeFlags.Union) return (base as Sync.UnionOrIntersectionType).getTypes().some((member) => this.isContainerType(member, depth));
    if (!(base.flags & TypeFlags.Object)) return false;
    if (this.facts.isArray(base)) return true;
    if (this.checker.isTupleType(base)) return depth < 3 && this.facts.typeArguments(base).some((arg) => this.isContainerType(arg, depth + 1));
    if (/^(Readonly)?(Weak)?(Map|Set)$/.test(base.getSymbol()?.name ?? '')) return true;
    if (this.facts.direct(base).length || this.checker.getSignaturesOfType(base, SignatureKind.Call).length) return false;
    return this.checker.getIndexInfosOfType(base).length > 0;
  }

  /** Whether values of a type are records keyed by strings or numbers (`Record<string, Todo[]>`), not lists, collections or schema objects. */
  protected isRecordType(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const base = this.withoutNullishType(type);
    return !!(base.flags & TypeFlags.Object) && !this.facts.isArray(base) && !this.checker.isTupleType(base) &&
      !/^(Readonly)?(Weak)?(Map|Set)$/.test(base.getSymbol()?.name ?? '') && this.isContainerType(base);
  }

  /** Whether a list, collection, record or iterator holds lists or collections (see `isContainerType`). */
  protected holdsContainers(type: Sync.Type): boolean {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    const base = this.withoutNullishType(type);
    if (base.flags & TypeFlags.Union) return (base as Sync.UnionOrIntersectionType).getTypes().some((member) => this.holdsContainers(member));
    if (!(base.flags & TypeFlags.Object)) return false;
    if (this.facts.isArray(base) || this.checker.isTupleType(base) || /^(Readonly)?(Weak)?(Map|Set)$|Iterator|Iterable|Generator/.test(base.getSymbol()?.name ?? '')) {
      return this.facts.typeArguments(base).some((arg) => this.isContainerType(arg));
    }
    const index = this.checker.getIndexTypeOfType(base, IndexKind.String) ?? this.checker.getIndexTypeOfType(base, IndexKind.Number);
    return !!index && this.isContainerType(index);
  }

  /**
   * The calls of the module that hand on a value of a name, something in it or a `const` that names it again (`add(rows,
   * todo)`, `add(byKind.open, todo)`, `const more = rows; add(more, todo)`). By the syntax alone.
   */
  protected handedTo(name: string): readonly HandedCall[] {
    if (!this.callsHanding) {
      const k = this.kind;
      const found = this.callsHanding = new Map<string, HandedCall[]>();
      const names: { name: string; of: string }[] = [];
      const visit = (node: Ast.Node): void => {
        if (node.kind === k.CallExpression) {
          const callee = this.skipOuter((node as Ast.CallExpression).expression);
          const builtin = callee.kind === k.PropertyAccessExpression && /^(Object|Array|JSON|Math|Promise|console)$/.test(this.text((callee as Ast.PropertyAccessExpression).expression));
          if (!builtin) for (const [index, argument] of (node as Ast.CallExpression).arguments.entries()) {
            const given = this.rootName(argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument);
            if (given !== undefined) found.set(given, [...found.get(given) ?? [], { call: node as Ast.CallExpression, index }]);
          }
        } else if (node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).name.kind === k.Identifier && (node as Ast.VariableDeclaration).initializer) {
          const of = this.rootName((node as Ast.VariableDeclaration).initializer!);
          if (of !== undefined) names.push({ name: ((node as Ast.VariableDeclaration).name as Ast.Identifier).text, of });
        }
        node.forEachChild(visit);
      };
      visit(this.sourceFile);
      for (let pass = 0, grew = true; grew && pass < 4; pass++) {
        grew = false;
        for (const { name: again, of } of names) for (const each of found.get(again) ?? []) {
          if (again === of || found.get(of)?.includes(each)) continue;
          found.set(of, [...found.get(of) ?? [], each]);
          grew = true;
        }
      }
    }
    return this.callsHanding.get(name) ?? [];
  }

  /** The name a value is read from (`rows`, `byKind.open!`, `m.get(key)`), by the syntax. */
  private rootName(value: Ast.Node): string | undefined {
    const k = this.kind;
    let at = this.skipOuter(value);
    for (;;) {
      if (at.kind === k.Identifier) return (at as Ast.Identifier).text;
      if (at.kind === k.PropertyAccessExpression || at.kind === k.ElementAccessExpression) at = this.skipOuter((at as Ast.PropertyAccessExpression).expression);
      else if (at.kind === k.CallExpression && this.calleeMember((at as Ast.CallExpression).expression)?.name === 'get') at = this.skipOuter((at as Ast.CallExpression).expression);
      else return undefined;
    }
  }

  /** Whether a function is handed a value of this name, or its member, and puts something into it (see `putsOf`). */
  protected filledElsewhere(name: string, member: string | undefined): boolean {
    const key = name + '\0' + (member ?? '');
    let answer = this.filledByOthers.get(key);
    if (answer === undefined) {
      this.filledByOthers.set(key, false);
      answer = this.handedTo(name).some(({ call, index }) => this.calleeBodies(call).some((fn) => fn.body && !fn.typeParameters?.length &&
        // (The container itself, whose member the function fills, or the member.)
        this.putsOf(fn, index, member !== undefined && this.skipOuter(call.arguments[index]!).kind === this.kind.Identifier ? member : undefined).length > 0));
      this.filledByOthers.set(key, answer);
    }
    return answer;
  }

  /**
   * What a function puts into the container it is given as its parameter `index`, or into its `member` (`rows.push(extra)`,
   * `rows[0] = extra`, also through a function it hands it to): for each, the parameters it is or is made of,
   * undefined when it is something else, and where. Its nodes may be of another module: only its syntax and types are asked, nothing in it is resolved.
   */
  protected putsOf(fn: FnNode, index: number, member?: string, depth = 0): { from: readonly number[] | undefined; at: Ast.Node }[] {
    const k = this.kind;
    // (One of a rest parameter's too: `fill(todo, ...lists)`.)
    const last = fn.parameters.at(-1);
    const parameter = fn.parameters[index] ?? (last?.dotDotDotToken ? last : undefined);
    if (!fn.body || !parameter || parameter.name.kind !== k.Identifier || depth > 4) return [];
    // (`extra = other; rows.push(extra)`: not what the call gives.)
    const assigned = new Set<string>();
    const assignments = (node: Ast.Node): void => {
      if (this.isAssignment(node) && node.left.kind === k.Identifier) assigned.add((node.left as Ast.Identifier).text);
      node.forEachChild(assignments);
    };
    assignments(fn.body);
    // The parameters a value put in is (`extra`, `[extra]`, an item of `extras`), undefined for anything else that may be data.
    const from = (value: Ast.Node, deep = 0): number[] | undefined => {
      const inner = this.skipOuter(value.kind === k.SpreadElement ? (value as Ast.SpreadElement).expression : value);
      const all = (values: readonly Ast.Node[]) => {
        const each = values.map((one) => from(one, deep + 1));
        return each.every((one) => one) ? each.flatMap((one) => one!) : undefined;
      };
      if (deep > 6) return undefined;
      if (inner.kind === k.ArrayLiteralExpression) return all((inner as Ast.ArrayLiteralExpression).elements);
      if (inner.kind === k.ConditionalExpression) return all([(inner as Ast.ConditionalExpression).whenTrue, (inner as Ast.ConditionalExpression).whenFalse]);
      if (inner.kind !== k.Identifier) return this.holdsSchema(inner) ? undefined : [];
      if (assigned.has((inner as Ast.Identifier).text)) return undefined;
      const declaration = this.declarationOf(inner);
      const at = fn.parameters.findIndex((each) => same(each, declaration));
      if (at >= 0) return fn.parameters[at]!.dotDotDotToken ? undefined : [at];
      const list = declaration?.parent;
      if (declaration?.kind === k.VariableDeclaration && list?.parent?.kind === k.ForOfStatement) return from((list.parent as Ast.ForOfStatement).expression, deep + 1);
      if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer) return from((declaration as Ast.VariableDeclaration).initializer!, deep + 1);
      if (declaration?.kind === k.Parameter && list && this.isFunctionLiteral(list) && same(list.parameters[0], declaration) && list.parent?.kind === k.CallExpression) {
        const member = this.calleeMember((list.parent as Ast.CallExpression).expression);
        if (member?.name === 'forEach') return from(member.receiver, deep + 1);
      }
      return this.holdsSchema(inner) ? undefined : [];
    };
    const wide: { names?: (node: Ast.Node) => boolean } = {};
    const puts = this.syntacticPuts(parameter.name as Ast.Identifier, member, wide).map((at) => ({ from: from(at), at }));
    const name = (parameter.name as Ast.Identifier).text;
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const callee = this.skipOuter(call.expression);
        for (const [position, argument] of call.arguments.entries()) {
          // The container (also whole where its member is what is filled), or a list taken out of it.
          const given = this.skipOuter(argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument);
          const whole = given.kind === k.Identifier && (given as Ast.Identifier).text === name && same(this.declarationOf(given), parameter);
          if (!whole && !wide.names?.(given)) continue;
          // `Array.prototype.push.call(rows, extra)`
          const run = position === 0 ? this.calleeMember(callee) : undefined;
          if ((run?.name === 'call' || run?.name === 'apply') && FILLERS.has(this.calleeMember(run.receiver)?.name ?? '')) {
            puts.push(...call.arguments.slice(1).map((at) => ({ from: from(at), at: at as Ast.Node })));
            continue;
          }
          for (const inner of this.calleeBodies(call)) {
            if (same(inner, fn)) continue;
            for (const put of this.putsOf(inner, position, whole ? member : undefined, depth + 1)) {
              const passed = put.from?.map((each) => call.arguments[each]);
              if (!passed || passed.some((each) => !each || each.kind === k.SpreadElement)) puts.push({ from: undefined, at: put.at });
              else puts.push(...passed.map((each) => ({ from: from(each!), at: each! as Ast.Node })));
            }
          }
        }
      }
      node.forEachChild(visit);
    };
    visit(fn.body);
    return puts.filter((put) => !put.from || put.from.some((each) => each !== index));
  }

  /** Whether a value carries schema data, or holds some. */
  private holdsSchema(value: Ast.Node): boolean {
    return this.carriedAt(value).length > 0 || this.heldTypenames(this.typeAt(value)).length > 0;
  }

  /** `helperFills` of a function of another module: the arguments it puts in, or why not. */
  private foreignFills(call: Ast.CallExpression, fn: FnNode, index: number, label: string, member: string | undefined): Ast.Node[] | string | undefined {
    if (fn.typeParameters?.length) return undefined;
    const out: Ast.Node[] = [];
    for (const { from, at } of this.putsOf(fn, index, member)) {
      const given = from?.filter((each) => each !== index).map((each) => call.arguments[each]);
      if (!given || given.some((each) => !each || each.kind === this.kind.SpreadElement)) {
        const name = this.functionName(fn) ?? this.text(call.expression);
        return `"${label}" is filled by "${name}" at ${this.host.position(at)} with "${this.shortText(at)}", which "${name}" is not given as an argument, ` +
          `so the compiler cannot tell what it is. Give "${name}" what it puts in (${name}(${label}, todo), putting in todo as it is), or fill "${label}" where it is read`;
      }
      out.push(...given as Ast.Node[]);
    }
    return out;
  }

  /**
   * What a function of this module puts into the container a call hands it (`addTo(groups,
   * key, todo)`), as this call passes it: the arguments it puts in. Why not, when it puts
   * in what it does not get through its parameters or hands the container on. Undefined
   * when the function is not one whose fills are followed.
   */
  protected helperFills(call: Ast.CallExpression, fn: FnNode, node: Ast.Node, label: string, typedBy?: readonly Sync.Type[], member?: string): Ast.Node[] | string | undefined {
    const k = this.kind;
    const index = call.arguments.findIndex((arg) => same(arg, node));
    const parameter = index >= 0 ? fn.parameters[index] : undefined;
    if (!parameter || parameter.dotDotDotToken || parameter.name.kind !== k.Identifier || !fn.body || this.helpersFilling.has(fn)) return undefined;
    if (fn.getSourceFile().fileName !== this.file) return typedBy ? undefined : this.foreignFills(call, fn, index, label, member);
    // A package's object (`typedBy`): what the function's parameter takes is what its type's arguments are there
    // (`addTo<T>(box: Box<T>, row: T)`); a parameter typed without them hides what goes in.
    const inner = typedBy ? this.facts.typeArguments(this.withoutNullish(this.typeAt(parameter.name))) : undefined;
    if (inner && !inner.length) return `"${label}" is handed to "${this.functionName(fn) ?? this.text(call.expression)}" at line ${this.lineOf(call)} as a "${this.text(parameter.type ?? parameter.name)}", whose methods may put other data into it that the compiler does not follow. Type the parameter with what it holds (Box<Todo>), or fill "${label}" where it is read`;
    this.helpersFilling.add(fn);
    let puts: Ast.Node[] | string | undefined;
    try {
      puts = this.fillsOf(parameter.name as Ast.Identifier, label, member, true, inner);
    } finally {
      this.helpersFilling.delete(fn);
    }
    if (puts === undefined) return [];
    if (typeof puts === 'string') return puts;
    const name = this.functionName(fn) ?? this.text(call.expression);
    const out: Ast.Node[] = [];
    for (const put of puts) {
      const value = this.resolve(put.kind === k.SpreadElement ? (put as Ast.SpreadElement).expression : put);
      if (value === CYCLE) continue;
      const indexes = new Set<number>();
      let lost = !!value.why || !!value.members || !!value.lazy;
      for (const target of value.targets) {
        const root = target.root;
        const slot = root.kind === 'fragment' && this.fragmentFns.get(root) === fn ? this.entryOf(fn)?.slots.find((candidate) => candidate.fragment === root.name) : undefined;
        if (slot && !slot.path.length && target.set === root.set) indexes.add(slot.index);
        else lost = true;
      }
      if (value.param) {
        if (same(value.param.fn, fn) && !value.param.path.length) indexes.add(value.param.index);
        else lost = true;
      }
      for (const at of indexes) {
        const arg = call.arguments[at];
        if (at === index) continue;
        if (!arg || arg.kind === k.SpreadElement) lost = true;
        else out.push(arg);
      }
      if (lost) {
        return `"${label}" is filled by "${name}" at line ${this.lineOf(put)} with "${this.shortText(put)}", which "${name}" is not given as an argument, ` +
          `so the compiler cannot tell what it is. Give "${name}" what it puts in (${name}(${label}, todo), putting in todo as it is), or fill "${label}" where it is read`;
      }
    }
    return out;
  }

  /** Whether a value is made of a container's own lists: they are taken out of it, or held in a list or object written there (see `syntacticPuts`). */
  private partOf(inner: Ast.Node, named: (node: Ast.Node) => boolean, whole: (node: Ast.Node) => boolean): boolean {
    const k = this.kind;
    if (inner.kind === k.ArrayLiteralExpression) return (inner as Ast.ArrayLiteralExpression).elements.some((each) => (each.kind === k.SpreadElement
      ? named((each as Ast.SpreadElement).expression) && this.holdsContainers(this.typeAt((each as Ast.SpreadElement).expression)) : named(each)));
    if (inner.kind === k.ObjectLiteralExpression) return (inner as Ast.ObjectLiteralExpression).properties.some((each) =>
      (each.kind === k.PropertyAssignment && named((each as Ast.PropertyAssignment).initializer)) || (each.kind === k.ShorthandPropertyAssignment && named((each as Ast.ShorthandPropertyAssignment).name)));
    if (inner.kind === k.BinaryExpression) return named((inner as Ast.BinaryExpression).right) && !this.isComparison((inner as Ast.BinaryExpression).operatorToken.kind);
    if (inner.kind !== k.CallExpression) return false;
    const { expression, arguments: given } = inner as Ast.CallExpression;
    const member = this.calleeMember(expression);
    // The same list (`rows.sort()`), or what holds its lists: `groups.values()`, `lists.filter(...)`, `Object.values(rec)`.
    if (member && named(member.receiver)) return RETURNS_RECEIVER.has(member.name ?? '') || this.isContainerType(this.typeAt(inner)) && this.holdsContainers(this.typeAt(member.receiver)) || this.holdsContainers(this.typeAt(inner));
    // (By the identifier: `text` reads this module's source, and the code may be another's.)
    const global = member && this.skipOuter(member.receiver);
    return global?.kind === k.Identifier && /^(Object|Array)$/.test((global as Ast.Identifier).text) && given.some((each) => (named(each) || whole(each)) && this.holdsContainers(this.typeAt(each)));
  }

  private isComparison(operator: number): boolean {
    const k = this.kind;
    return ([k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken, k.InKeyword, k.InstanceOfKeyword] as number[]).includes(operator);
  }

  /** The names a node binds to lists taken out of a container (`for (const list of groups.values())`, `lists.forEach((list) => ...)`, a pattern, `at = groups.get(key)`). */
  private takenFrom(node: Ast.Node, named: (node: Ast.Node) => boolean): string[] {
    const k = this.kind;
    const out: string[] = [];
    const bind = (name: Ast.Node | undefined, value?: Ast.Node): void => {
      if (name?.kind === k.Identifier) {
        const type = this.typeAt(value ?? name);
        if (this.isContainerType(type) || this.holdsContainers(type)) out.push((name as Ast.Identifier).text);
      } else if (name?.kind === k.ArrayBindingPattern || name?.kind === k.ObjectBindingPattern) {
        for (const each of (name as Ast.ArrayBindingPattern).elements) if (each.kind === k.BindingElement) bind((each as Ast.BindingElement).name);
      }
    };
    if (node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).initializer && named((node as Ast.VariableDeclaration).initializer!)) bind((node as Ast.VariableDeclaration).name);
    else if (node.kind === k.ForOfStatement && named((node as Ast.ForOfStatement).expression)) {
      const { initializer } = node as Ast.ForOfStatement;
      if (initializer.kind === k.VariableDeclarationList) for (const each of (initializer as Ast.VariableDeclarationList).declarations) bind(each.name);
    } else if (this.isAssignment(node) && node.left.kind === k.Identifier && named(node.right)) bind(node.left, node.right);
    else if (node.kind === k.CallExpression) {
      const member = this.calleeMember((node as Ast.CallExpression).expression);
      const fn = (node as Ast.CallExpression).arguments[0] && this.skipOuter((node as Ast.CallExpression).arguments[0]!);
      if (fn && this.isFunctionLiteral(fn) && member && (named(member.receiver) || (node as Ast.CallExpression).arguments.some((each) => named(each)))) {
        for (const parameter of fn.parameters) bind(parameter.name);
      }
    }
    return out;
  }

  /**
   * What the code in a container's scope puts into it, read from the syntax alone: the
   * arguments of `push`/`set`/... called on its name, on a `const` that names it again
   * or on either branch of a conditional, and what is assigned to an element of it. With
   * `member`, through that property of it (`acc.open.push(todo)`). A superset of what
   * `fillsOf` finds through the checker's references. `wide`: for a function whose code only
   * the syntax is asked of, also the lists taken out of it any way (`for (const list of
   * groups.values())`); it is given what tells whether a value is one of them.
   */
  protected syntacticPuts(name: Ast.Identifier, member: string | undefined, wide?: { names?: (node: Ast.Node) => boolean }): Ast.Node[] {
    const k = this.kind;
    let scope: Ast.Node = name;
    while (scope.parent && !this.isFunctionBoundary(scope) && scope.kind !== k.SourceFile) scope = scope.parent;
    const names = new Set([name.text]);
    /** Names of lists taken out of it (`wide`). */
    const lists = new Set<string>();
    const whole = (node: Ast.Node) => {
      const inner = this.skipOuter(node);
      return inner.kind === k.Identifier && names.has((inner as Ast.Identifier).text);
    };
    const named = (node: Ast.Node): boolean => {
      const inner = this.skipOuter(node);
      if (inner.kind === k.ConditionalExpression) {
        return named((inner as Ast.ConditionalExpression).whenTrue) || named((inner as Ast.ConditionalExpression).whenFalse);
      }
      if (wide && (inner.kind === k.Identifier ? lists.has((inner as Ast.Identifier).text) : this.partOf(inner, named, whole))) return true;
      if (member) {
        // `groups[todo.done ? 'a' : 'b']`: the member, when the key may name it.
        if (inner.kind === k.ElementAccessExpression) {
          const base = this.skipOuter((inner as Ast.ElementAccessExpression).expression);
          return base.kind === k.Identifier && names.has((base as Ast.Identifier).text) && this.mayBeKey((inner as Ast.ElementAccessExpression).argumentExpression, member);
        }
        return inner.kind === k.PropertyAccessExpression && (inner as Ast.PropertyAccessExpression).name.text === member &&
          this.skipOuter((inner as Ast.PropertyAccessExpression).expression).kind === k.Identifier &&
          names.has((this.skipOuter((inner as Ast.PropertyAccessExpression).expression) as Ast.Identifier).text);
      }
      if (inner.kind === k.Identifier) return names.has((inner as Ast.Identifier).text);
      // A list kept in it (`m.get(key)!`, `rec[key] ??= []`, `rec[key] ?? (rec[key] = [])`).
      if (inner.kind === k.ElementAccessExpression || inner.kind === k.PropertyAccessExpression) return named((inner as Ast.ElementAccessExpression).expression);
      if (inner.kind === k.CallExpression) {
        const get = this.calleeMember((inner as Ast.CallExpression).expression);
        return get?.name === 'get' && named(get.receiver);
      }
      if (inner.kind === k.BinaryExpression) {
        const operator = (inner as Ast.BinaryExpression).operatorToken.kind;
        return [k.QuestionQuestionToken, k.BarBarToken, k.QuestionQuestionEqualsToken, k.BarBarEqualsToken].includes(operator) &&
          named((inner as Ast.BinaryExpression).left);
      }
      return false;
    };
    if (wide) wide.names = named;
    const puts: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.CallExpression) {
        const member = this.calleeMember((node as Ast.CallExpression).expression);
        if (member && FILLERS.has(member.name ?? '') && named(member.receiver)) puts.push(...(node as Ast.CallExpression).arguments);
      } else if (this.isAssignment(node) && node.left.kind === k.ElementAccessExpression && named((node.left as Ast.ElementAccessExpression).expression)) {
        puts.push(node.right);
      } else if (!member && node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).name.kind === k.Identifier &&
          (node as Ast.VariableDeclaration).initializer && named((node as Ast.VariableDeclaration).initializer!)) {
        // `const out = list`: what is put in through `out` counts too (a later declaration is found on the next pass).
        names.add(((node as Ast.VariableDeclaration).name as Ast.Identifier).text);
      }
      if (wide) for (const taken of this.takenFrom(node, named)) lists.add(taken);
      node.forEachChild(visit);
    };
    for (let pass = 0, size = 0; pass < 4 && size !== names.size + lists.size; pass++) {
      size = names.size + lists.size;
      puts.length = 0;
      visit(scope);
    }
    return puts;
  }

  /** The node a parenthesized or asserted expression is in, past the wrappers. */
  protected skipOuterUp(node: Ast.Node | undefined): Ast.Node {
    const k = this.kind;
    let up = node;
    while (up && (up.kind === k.ParenthesizedExpression || up.kind === k.AsExpression || up.kind === k.SatisfiesExpression)) up = up.parent;
    return up ?? this.sourceFile;
  }

  /** `[]`, `{}`, `new Map()`: a container the code makes empty. */
  protected isEmptyContainer(inner: Ast.Node): boolean {
    if (inner.kind === this.kind.NewExpression) return !(inner as Ast.NewExpression).arguments?.length && this.isContainer(inner);
    return this.isEmptyLiteral(inner);
  }

  /**
   * `[]`, `[a, b]`, `new Map(...)`, `new Set(...)`, `new Array()`, and the new list a built-in gives back (`todos.filter(...)`,
   * `Array.from(todos)`, `[...todos].sort(...)`): a list or collection the code makes.
   */
  protected isContainer(node: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    if (inner.kind === k.ArrayLiteralExpression) return true;
    if (inner.kind === k.CallExpression) return this.makesList(inner as Ast.CallExpression);
    if (inner.kind === k.ConditionalExpression) {
      return this.isContainer((inner as Ast.ConditionalExpression).whenTrue) && this.isContainer((inner as Ast.ConditionalExpression).whenFalse);
    }
    // `const byId: Record<string, Todo> = {}`, filled with `byId[todo.id] = todo`.
    if (inner.kind === k.ObjectLiteralExpression) return !(inner as Ast.ObjectLiteralExpression).properties.length;
    // `m.get(key) ?? []`: the list in a container, or a new one.
    if (inner.kind === k.BinaryExpression) {
      const binary = inner as Ast.BinaryExpression;
      return (binary.operatorToken.kind === k.QuestionQuestionToken || binary.operatorToken.kind === k.BarBarToken) && this.isContainer(binary.right);
    }
    if (inner.kind !== k.NewExpression) return false;
    const callee = this.skipOuter((inner as Ast.NewExpression).expression);
    if (callee.kind !== k.Identifier || !['Map', 'Set', 'WeakMap', 'WeakSet', 'Array'].includes((callee as Ast.Identifier).text)) return false;
    const declaration = this.declarationOf(callee);
    return !declaration || isExternalPath(declaration.getSourceFile().fileName);
  }

  /** What a `reduce` callback puts into the lists of the object it starts from (`acc.open.push(todo)` from `{ open: [], done: [] }`). */
  protected accumulatorFills(parameter: Ast.ParameterDeclaration): Ast.Node[] | string | undefined {
    const k = this.kind;
    const name = parameter.name;
    const call = this.skipOuterUp(parameter.parent!.parent) as Ast.CallExpression;
    const start = this.skipOuter(call.arguments[1]!);
    if (name.kind !== k.Identifier || start.kind !== k.ObjectLiteralExpression) return undefined;
    const out: Ast.Node[] = [];
    for (const property of (start as Ast.ObjectLiteralExpression).properties) {
      const member = property.kind === k.PropertyAssignment && this.isContainer((property as Ast.PropertyAssignment).initializer) ? this.nameOfProperty(property.name) : undefined;
      const fills = member && this.fillsOf(name as Ast.Identifier, `${(name as Ast.Identifier).text}.${member}`, member);
      if (typeof fills === 'string') return fills || undefined;
      if (fills) out.push(...fills);
    }
    return out.length ? out : undefined;
  }

  /** For `isContainer`: a call of a built-in that returns a list nothing else holds. */
  private makesList(call: Ast.CallExpression): boolean {
    const member = this.calleeMember(call.expression);
    const name = member?.name;
    if (!member || !name) {
      const callee = this.text(this.skipOuter(call.expression));
      return callee === 'Array' || (callee === 'structuredClone' && !!call.arguments[0] && this.isContainerType(this.typeAt(call.arguments[0])));
    }
    // (Asked by name first, before the checker is.)
    if (RETURNS_RECEIVER.has(name) && name !== 'set' && name !== 'add') return this.isContainer(member.receiver);
    const owner = this.text(member.receiver);
    if (owner === 'Array') return name === 'from' || name === 'of';
    if (owner === 'Object') {
      return ['values', 'entries', 'fromEntries', 'groupBy'].includes(name) || (name === 'assign' && !!call.arguments[0] && this.isContainer(call.arguments[0]));
    }
    if (owner === 'Map') return name === 'groupBy';
    return NEW_LISTS.has(name) && this.facts.isArray(this.withoutNullishType(this.typeAt(member.receiver)));
  }
}
