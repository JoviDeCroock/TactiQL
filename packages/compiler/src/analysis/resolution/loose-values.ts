/**
 * Values whose type says less than the data (`unknown`, `object`, a generic): held data, boxed values, and lists the
 * code makes.
 */
import { type FnNode, type ParamPath, type Target, type Value } from '../analysis-types.ts';
import { dedupeTargets } from '../analyze-functions.ts';
import { CYCLE, EMPTY } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { ELEMENT_KEEPERS, isExternalPath } from '../builtins.ts';
import { ArgumentValues } from '../contexts/argument-values.ts';
import { same } from '../../shared/node-keys.ts';

/** Methods of a Map, Set, list or iterator that give back what it holds (`Array.from` what it is given). */
const HANDS_BACK = new Set(['get', 'values', 'keys', 'entries', 'at', 'find', 'findLast', 'pop', 'shift', 'next', 'from', 'slice', 'filter', 'toReversed', 'toSorted']);

/** A call that puts `value` under `name` of a copy of `data` (see `keyedWrite`). */
export interface KeyedWrite {
  readonly data: Ast.Node;
  readonly name: string;
  readonly value: Ast.Node;
}

export abstract class LooseValues extends ArgumentValues {
  protected abstract within(node: Ast.Node, outer: Ast.Node): boolean;
  protected abstract mergeValues(values: readonly Value[]): Value;

  /** `heldTypenames` by type id: lists and collections of the same types recur in a module. */
  private held = new Map<number, readonly string[]>();
  private withUnknown = new Set<number>();

  /** The reasons `heldLoosely` gave, each with the container it names: a read of a field through any type says them (see `resolveMember`). */
  protected looseWhys = new Map<string, string>();
  /** A library's copy of schema data whose type the library computes from the data's (`merge(todo, { done: true })`, ramda's `mergeRight`, remeda's `set(todo, 'done', true)`, typed `Merge<T, S>`, `O.Assign<L, [R]>`, a mapped type): the declared result is built from a type parameter that an argument of one schema type fills, and the result the call gets is an object whose properties are fields of that type, at least one, or properties of what the call is handed beside it. Its fields are the argument's, read where they are read (`libraryResult`), and listing or serializing it reads every one (`wholePart`). `'unrelated'` where the result is built from the data but the checker reduces it to `any` or to an index signature, so nothing ties what is read of it to the data's fields (TACTIQL1352 at the call, see `checkWholeReads`). Undefined for any other call. The data itself or a list of it (`clone`, `sortBy`), `Pick<T, K>` and `Omit<T, K>` are `heldTypenames`' (in `WholeReads`). */
  protected abstract libraryCopy(call: Ast.CallExpression): readonly string[] | 'unrelated' | undefined;
  protected abstract resolve(node: Ast.Node): Value;
  protected abstract withWritten(targets: readonly Target[], members: Value['members'], lazy?: Value['lazy'], computed?: Value['computed']): readonly Target[];
  /** Where a value that may be one of several expressions comes from (in `TracedValues`). */
  protected abstract union(nodes: readonly (Ast.Node | undefined)[], chosen?: boolean): Value;
  protected abstract compatible(targets: readonly Target[], typenames: readonly string[]): readonly Target[];
  /** Expressions a function can return (in `LostReads`). */
  protected abstract returnsOf(fn: FnNode): Ast.Node[];
  /** A `const` of this module made by a library call that no code hands data to (`const column = createColumnHelper<Todo>()`) (in `ResolvedCalls`). */
  protected abstract sealedHelper(node: Ast.Node): boolean;
  /** Whether schema data is in an argument (in `ResolvedCalls`). */
  protected abstract handsData(argument: Ast.Node, own: (node: Ast.Node) => boolean): boolean;

  /**
   * Where a helper's value goes, nothing puts data in it (see `sealedHelper`): a call of its methods given no data
   * (`group.add(...todos)` is one that is), whose result goes on the same way; a member read; an item of a list or object
   * that goes on the same way; an argument of a package's function (`useTable({ columns })`) or a tag of the DOM or a
   * package; a `const` whose every use is such a place; what a function handed to a package's function returns
   * (`useMemo(() => [...], [])`), where that call's result goes on the same way; a statement of its own. Anything else
   * (a `let`, a return, a function or component of the project) may put data in it.
   */
  protected quietPlace(expression: Ast.Node, own: (node: Ast.Node) => boolean, depth: number): boolean {
    const k = this.kind;
    if (depth > 8) return false;
    let at: Ast.Node = expression;
    let parent = at.parent;
    while (parent && (parent.kind === k.ParenthesizedExpression || parent.kind === k.NonNullExpression || parent.kind === k.AsExpression ||
      parent.kind === k.SatisfiesExpression)) {
      at = parent;
      parent = parent.parent;
    }
    if (!parent) return false;
    if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, at)) {
      const call = parent.parent;
      if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, parent)) return true;
      return !(call as Ast.CallExpression).arguments.some((argument) => this.handsData(argument, own)) && this.quietPlace(call, own, depth + 1);
    }
    if (parent.kind === k.ArrayLiteralExpression || parent.kind === k.SpreadElement || parent.kind === k.SpreadAssignment) return this.quietPlace(parent, own, depth + 1);
    if ((parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, at)) || parent.kind === k.ShorthandPropertyAssignment) {
      return !!parent.parent && this.quietPlace(parent.parent, own, depth + 1);
    }
    if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && ((parent as Ast.CallExpression).arguments ?? []).some((argument) => same(argument, at))) {
      return !this.mayBeProjectFunction((parent as Ast.CallExpression).expression);
    }
    if (parent.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) {
      const tag = parent.parent.parent?.parent as Ast.JsxOpeningLikeElement | undefined;
      if (!tag?.tagName) return false;
      return (tag.tagName.kind === k.Identifier && /^[a-z]/.test((tag.tagName as Ast.Identifier).text)) || !this.mayBeProjectFunction(tag.tagName);
    }
    if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, at)) {
      const name = (parent as Ast.VariableDeclaration).name;
      if (name.kind !== k.Identifier || !this.isConstName(name)) return false;
      return this.usesOf(name as Ast.Identifier).every((use) => this.quietPlace(use, own, depth + 1));
    }
    // Returned by a function handed to a package's function (`useMemo(() => [column.display(...)], [])`).
    let fn: Ast.Node | undefined = this.isFunctionLiteral(parent) && same((parent as FnNode).body, at) ? parent : undefined;
    if (!fn && parent.kind === k.ReturnStatement) {
      fn = parent.parent;
      while (fn && !this.isFunctionLiteral(fn) && fn.kind !== k.FunctionDeclaration && fn.kind !== k.MethodDeclaration) fn = fn.parent;
      if (fn && !this.isFunctionLiteral(fn)) return false;
    }
    if (fn) {
      let outer = fn.parent;
      while (outer && (outer.kind === k.ParenthesizedExpression)) outer = outer.parent;
      return outer?.kind === k.CallExpression && !this.mayBeProjectFunction((outer as Ast.CallExpression).expression) &&
        this.quietPlace(outer, own, depth + 1);
    }
    return parent.kind === k.ExpressionStatement;
  }

  /**
   * What a library call or constructor returns: only data it was given, the same
   * objects in another box (`Object.groupBy`, `new Map(entries)`, `Array.from(set)`),
   * so it reads from the selections of its receiver and arguments, for the schema types
   * the result can hold.
   */
  protected libraryResult(call: Ast.CallExpression | Ast.NewExpression, receiver: Ast.Node | undefined): Value {
    let typenames = this.heldTypenames(this.typeAt(call));
    // A copy the library computes of the data (`mergeRight(todo, extra)`): the data's type, beside what it holds in its
    // fields (its author).
    if (call.kind === this.kind.CallExpression) {
      const copy = this.libraryCopy(call as Ast.CallExpression);
      if (Array.isArray(copy)) typenames = [...new Set([...typenames, ...copy])];
    }
    const write = call.kind === this.kind.CallExpression ? this.keyedWrite(call as Ast.CallExpression) : undefined;
    if (write) return this.writtenOver(write);
    if (!typenames.length) return this.genericResult(call, receiver) ?? this.heldLoosely(call, receiver) ?? EMPTY;
    const passed = this.returnSources(call.arguments ?? []);
    if (typeof passed === 'string') return { targets: EMPTY.targets, why: passed };
    const given = this.union([receiver, ...passed]);
    // Made from a helper no code hands data to, given none itself (`column.accessor('text')`), and going only where nothing
    // puts data in it (`quietPlace`; not `const group = helper.group(); group.add(...todos)`): it holds none either.
    if (receiver && this.sealedHelper(receiver) && !given.targets.length && !given.why && this.quietPlace(call, (node) => this.sealedHelper(node), 0) &&
      passed.every((node) => this.resolve(node).sealed || !this.heldTypenames(this.typeAt(node)).length)) return { targets: EMPTY.targets, sealed: true };
    const targets = this.compatible(this.boxedTargets(given, 0), typenames);
    // Given a value that is being worked out (`m.get(key)` while `m` is filled with what it returns): that path adds nothing.
    if (!targets.length && !given.why && [receiver, ...passed].some((node) => node && this.resolve(node) === CYCLE)) return CYCLE;
    // Given data that cannot be traced (`new Set(getRows())`): what it hands back cannot either, for the same reason.
    return targets.length ? { targets } : given.why && !given.targets.length ? { targets, why: given.why } : EMPTY;
  }

  /**
   * A call of a package that gives back one piece of data with another under a name written in it (ramda's `assoc('author',
   * viewer, todo)`, remeda's `set(todo, 'author', viewer)`, `addProp(todo, 'owner', viewer)`), as its types say it: the
   * result has every property of the one, and the other's type under the name. It is `{ ...todo, author: viewer }`, and
   * followed as that. Undefined for any other call, and where both are of one type, which does not say which is under the
   * name.
   */
  protected keyedWrite(call: Ast.CallExpression): KeyedWrite | undefined {
    if (call.arguments.length !== 3 || call.arguments.some((argument) => argument.kind === this.kind.SpreadElement)) return undefined;
    const names = call.arguments.map((argument) => this.literalKey(argument)).filter((name) => name !== undefined);
    if (names.length !== 1 || !/^[A-Za-z_$][\w$]*$/.test(names[0]!) || !this.isExternalCall(call)) return undefined;
    const name = names[0]!;
    const [first, second] = call.arguments.filter((argument) => this.literalKey(argument) === undefined);
    const typesOf = (node: Ast.Node) => this.facts.direct(this.withoutNullish(this.typeAt(node)));
    const result = this.withoutNullish(this.typeAt(call));
    const { TypeFlags } = this.host.backend.sync;
    if (!(result.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.isList(result)) return undefined;
    const under = this.facts.propertyType(result, name);
    const written = under ? this.facts.direct(this.withoutNullish(under)) : [];
    if (!written.length) return undefined;
    for (const [data, value] of [[first!, second!], [second!, first!]] as const) {
      const [own, other] = [typesOf(data), typesOf(value)];
      if (!own.length || !other.length || own.some((typename) => other.includes(typename)) || !written.every((typename) => other.includes(typename))) continue;
      const kept = this.checker.getPropertiesOfType(this.withoutNullish(this.typeAt(data))).every((property) =>
        property.name === name || !!this.facts.propertySymbol(result, property.name));
      if (kept) return { data, name, value };
    }
    return undefined;
  }

  /** What `{ ...data, [name]: value }` is (see `keyedWrite`). */
  private writtenOver({ data, name, value }: KeyedWrite): Value {
    const spread = this.resolve(data);
    if (!spread.targets.length) return spread;
    const members = new Map(spread.members).set(name, [value]);
    const lazy = new Map(spread.lazy);
    lazy.delete(name);
    return { ...spread, targets: this.withWritten(spread.targets, members, lazy, spread.computed), members, lazy: lazy.size ? lazy : undefined };
  }

  /**
   * A method of a Map, Set, list or iterator, or `Array.from`, that gives back what it holds, typed so that the type says
   * nothing of it (`m.get(key)` of a `Map<number, object>`, `m.keys()` of a `Map<object, number>`), where the code put
   * schema data in (`m.set(1, todo)`): the data comes back, but nothing ties what is read of it to the query, so it is
   * not followed, and a read of a field of it says why (TACTIQL1001). Undefined for any other call.
   */
  private heldLoosely(call: Ast.CallExpression | Ast.NewExpression, receiver: Ast.Node | undefined): Value | undefined {
    const k = this.kind;
    if (call.kind !== k.CallExpression) return undefined;
    const callee = this.skipOuter((call as Ast.CallExpression).expression);
    const method = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : undefined;
    if (!method || !HANDS_BACK.has(method)) return undefined;
    const inputs = method === 'from' ? (call as Ast.CallExpression).arguments.slice(0, 1) : receiver ? [receiver] : [];
    if (!inputs.length || !this.loosely(this.withoutNullish(this.typeAt(call)), 0)) return undefined;
    const given = this.union(inputs);
    if (!given.targets.length) return given.why ? { targets: EMPTY.targets, why: given.why } : undefined;
    const typenames = [...new Set(given.targets.map((target) => target.set.type))].join(' | ');
    const why = `"${this.shortText(call)}" gives back the ${typenames} data put into "${this.shortText(inputs[0]!)}" typed ` +
      `${this.checker.typeToString(this.typeAt(call))}, which says nothing of what is read of it (type what it holds as ${typenames})`;
    this.looseWhys.set(why, this.shortText(inputs[0]!));
    return { targets: EMPTY.targets, why };
  }

  /** A reason of `heldLoosely`'s kind, given elsewhere (a callback's parameter typed loosely), for the container `held`. */
  protected looseWhy(why: string, held: string): string {
    this.looseWhys.set(why, held);
    return why;
  }

  /** Whether an error says a reason of `heldLoosely`'s kind for the container written `held`: what is put into it is said there. */
  protected looselyReported(held: string): boolean {
    const whys = [...this.looseWhys].filter(([, container]) => container === held).map(([why]) => why);
    return whys.length > 0 && this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && whys.some((why) => diagnostic.message.includes(why)));
  }

  /** Whether a reason is one of `heldLoosely`'s kind. */
  protected isLooseWhy(why: string | undefined): boolean {
    return why !== undefined && this.looseWhys.has(why);
  }

  /** Whether a type says nothing of what it holds: `object`, `unknown` or `any`, or a list, iterator, tuple, Map or Set of them. */
  private loosely(type: Sync.Type, depth: number): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    if (depth > 3) return false;
    if (this.saysNothing(type)) return true;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.loosely(member, depth));
    if (!(type.flags & TypeFlags.Object) || !((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference)) return false;
    return this.facts.typeArguments(type).some((argument) => this.loosely(this.withoutNullish(argument), depth + 1));
  }

  /** Whether a type is or holds (in type arguments, elements, properties and index signatures, 3 levels) a function. */
  protected holdsFunctions(type: Sync.Type | undefined, depth: number): boolean {
    const { TypeFlags, ObjectFlags, SignatureKind } = this.host.backend.sync;
    if (!type || depth > 3) return false;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.holdsFunctions(member, depth));
    if (!(type.flags & TypeFlags.Object)) return false;
    if (this.checker.getSignaturesOfType(type, SignatureKind.Call).length) return true;
    if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
      return this.facts.typeArguments(type).some((argument) => this.holdsFunctions(argument, depth + 1));
    }
    if (this.checker.getIndexInfosOfType(type).some((info) => this.holdsFunctions(info.valueType, depth + 1))) return true;
    const properties = this.checker.getPropertiesOfType(type);
    return properties.length <= 64 && this.facts.typesOfSymbols(properties).some((property) => this.holdsFunctions(property, depth + 1));
  }

  /** Whether a type is or holds (in type arguments, elements, properties and index signatures, 4 levels) an object that is not a function. */
  protected holdsObjects(type: Sync.Type, depth: number): boolean {
    const { TypeFlags, ObjectFlags, SignatureKind } = this.host.backend.sync;
    if (depth > 4) return false;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.holdsObjects(member, depth));
    if (!(type.flags & TypeFlags.Object) || this.checker.getSignaturesOfType(type, SignatureKind.Call).length) return false;
    if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
      return this.facts.typeArguments(type).some((argument) => this.holdsObjects(argument, depth + 1));
    }
    const indexes = this.checker.getIndexInfosOfType(type);
    if (indexes.length) return indexes.some((info) => this.holdsObjects(info.valueType, depth + 1));
    return this.checker.getPropertiesOfType(type).length > 0;
  }

  /**
   * In a generic function (`uniq<T>(items: T[]) { return new Set(items); }`), what a
   * library call returns of a value of a type parameter is that value's data: whatever
   * the caller passes. When it is given exactly one parameter of the function (and
   * functions besides), it hands that parameter on, and each caller reads the result as
   * what it passes for it. Undefined otherwise.
   */
  private genericResult(call: Ast.CallExpression | Ast.NewExpression, receiver: Ast.Node | undefined): Value | undefined {
    const fn = this.functionOf(call);
    if (!fn || !this.inGeneric(call) || !this.mentionsTypeParameter(this.typeAt(call), 0)) return undefined;
    const computed = this.memoOfParameters(call);
    if (computed) return computed;
    const { SignatureKind } = this.host.backend.sync;
    const inputs = [...(receiver ? [receiver] : []), ...(call.arguments ?? [])].filter((node) => {
      const inner = this.skipOuter(node.kind === this.kind.SpreadElement ? (node as Ast.SpreadElement).expression : node);
      return !this.isFunctionLiteral(inner) && !this.primitiveOnly(inner) && !this.checker.getSignaturesOfType(this.typeAt(inner), SignatureKind.Call).length;
    });
    // `connection.edges.map((edge) => edge.node)`: what the callback returns of each item, not the items.
    const made = this.madeOfParameters(call);
    if (made) return this.listCallback(call) && made !== EMPTY ? made : undefined;
    const params: ParamPath[] = [];
    for (const input of inputs) {
      const value = this.resolve(input.kind === this.kind.SpreadElement ? (input as Ast.SpreadElement).expression : input);
      if (value.targets.length || value.members || value.lazy) return undefined;
      // (Of this function, or of one around it: `useMemo(() => items.filter(keep), [items, keep])`.)
      if (value.param && this.within(call, value.param.fn)) params.push(value.param);
    }
    return params.length === 1 ? { targets: EMPTY.targets, param: params[0]! } : undefined;
  }

  /**
   * `useMemo(() => [...items].sort((a, b) => ...), [items, by])` in a generic hook: what its function returns of the
   * hook's parameters. Each is among the dependencies (or there are none), so the value is computed again whenever the
   * caller passes other data, and never holds an earlier query's. Undefined for any other call.
   */
  private memoOfParameters(call: Ast.CallExpression | Ast.NewExpression): Value | undefined {
    const k = this.kind;
    if (call.kind !== k.CallExpression || this.hookName((call as Ast.CallExpression).expression) !== 'useMemo') return undefined;
    const [compute, dependencies] = (call as Ast.CallExpression).arguments.map((argument) => this.skipOuter(argument));
    if (!compute || !this.isFunctionLiteral(compute) || (dependencies && dependencies.kind !== k.ArrayLiteralExpression)) return undefined;
    const keyed = (dependencies as Ast.ArrayLiteralExpression | undefined)?.elements.map((element) => this.resolve(element).param).filter((param) => !!param);
    const value = this.union(this.returnsOf(compute as FnNode));
    const read = this.parametersRead(value, 0);
    return read?.length && read.every((param) => this.within(call, param.fn) &&
      (!keyed || keyed.some((other) => same(other.fn, param.fn) && other.index === param.index && other.path.every((name, at) => param.path[at] === name)))) ? value : undefined;
  }

  /** `items.map(...)`, `flatMap`, `reduce` and `Array.from(items, ...)`: what the language's method gives back is what its callback returns. */
  private listCallback(call: Ast.CallExpression | Ast.NewExpression): boolean {
    const member = call.kind === this.kind.CallExpression ? this.calleeMember(this.skipOuter((call as Ast.CallExpression).expression)) : undefined;
    if (!member?.name) return false;
    if (member.name === 'from') return this.isGlobalObject(member.receiver, 'Array');
    return ['map', 'flatMap', 'reduce', 'reduceRight'].includes(member.name) && this.isListValue(member.receiver);
  }

  /**
   * What the functions written in the call return where that is a member of the caller's data (`items.map((item) => item.node)`):
   * EMPTY where one may return something else that nothing follows (`(edge) => edge.node ?? cached`). Undefined where they
   * return only what the call is given, or values with no data (`filter`, `toSorted`).
   */
  private madeOfParameters(call: Ast.CallExpression | Ast.NewExpression): Value | undefined {
    const values: Value[] = [];
    let within = false;
    for (const argument of call.arguments ?? []) {
      const inner = this.skipOuter(argument);
      if (!this.isFunctionLiteral(inner)) continue;
      const returns = this.returnsOf(inner as FnNode).filter((node) => !this.primitiveOnly(node));
      if (!returns.length) continue;
      values.push(this.union(returns));
      within ||= (inner as FnNode).parameters.some((parameter) => parameter.name.kind === this.kind.Identifier && !!this.resolve(parameter.name).param?.path.length);
    }
    const read = values.map((value) => this.parametersRead(value, 0));
    if (read.length && read.every((params) => params?.length && params.every((param) => this.within(call, param.fn) && param.path.length))) return this.mergeValues(values);
    return within && read.length ? EMPTY : undefined;
  }

  /** The parameters a value is or holds (`{ sorted, first }`); undefined when it holds anything else that is followed. */
  private parametersRead(value: Value, depth: number): ParamPath[] | undefined {
    if (value === CYCLE || value.why || value.targets.length || value.lazy || value.computed?.length || value.feed || value.result || depth > 3) return undefined;
    const found = value.param ? [value.param] : [];
    for (const nodes of value.members?.values() ?? []) {
      for (const node of nodes) {
        const held = this.parametersRead(this.resolve(node), depth + 1);
        if (!held) return undefined;
        found.push(...held);
      }
    }
    return found;
  }

  /** Whether code is inside a function with type parameters (`function uniq<T>(...)`), as the syntax says: no checker request. */
  protected inGeneric(node: Ast.Node): boolean {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (this.isFnNode(parent) && (parent as FnNode).typeParameters?.length) return true;
    }
    return false;
  }

  /** Whether a type is or holds a type parameter, through unions, type arguments and plain object types (4 levels). */
  protected mentionsTypeParameter(type: Sync.Type, depth: number): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.TypeParameter) return true;
    if (depth > 4) return false;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.mentionsTypeParameter(member, depth + 1));
    }
    if (!(type.flags & TypeFlags.Object) || this.facts.direct(type).length) return false;
    if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
      return this.facts.typeArguments(type).some((argument) => this.mentionsTypeParameter(argument, depth + 1));
    }
    if (!((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous)) return false;
    const indexes = this.checker.getIndexInfosOfType(type);
    if (indexes.some((info) => this.mentionsTypeParameter(info.valueType, depth + 1))) return true;
    const properties = this.checker.getPropertiesOfType(type);
    return properties.length > 0 && properties.length <= 64 && this.facts.typesOfSymbols(properties).some((property) => this.mentionsTypeParameter(property, depth + 1));
  }

  /**
   * The selections a value reads from, with those of what it holds when it is an object
   * the code makes (`{ item: todo }`): what a library hands on of it (`Object.entries`,
   * `structuredClone`) is its contents.
   */
  protected boxedTargets(value: Value, depth: number): readonly Target[] {
    if (depth > 3 || (!value.members && !value.lazy && !value.computed)) return value.targets;
    const targets = [...value.targets];
    for (const nodes of value.members?.values() ?? []) for (const node of nodes) targets.push(...this.boxedTargets(this.resolve(node), depth + 1));
    for (const get of value.lazy?.values() ?? []) targets.push(...this.boxedTargets(get(), depth + 1));
    for (const member of value.computed ?? []) targets.push(...this.boxedTargets(member.get(), depth + 1));
    return dedupeTargets(targets);
  }

  /**
   * The schema types a value of a library type may hold: in its type arguments
   * (`Map<string, Todo>`), or else in its properties and index signatures
   * (`Partial<Record<K, Todo[]>>`, what `Object.groupBy` returns).
   */
  protected heldTypenames(type: Sync.Type): readonly string[] {
    const known = this.held.get(type.id);
    if (known) return known;
    const held = this.heldTypenamesUncached(type);
    this.held.set(type.id, held);
    return held;
  }

  /** Reuse the walk for schema names to notice a member typed unknown. */
  protected holdsUnknown(type: Sync.Type): boolean {
    this.heldTypenames(type);
    return this.withUnknown.has(type.id);
  }

  private heldTypenamesUncached(type: Sync.Type): readonly string[] {
    const part = this.partOfSchemaType(type);
    if (part.length) return part;
    const carried = this.facts.carried(type);
    if (carried.length && this.facts.direct(this.withoutNullish(type)).length) return carried;
    // Beside the schema types it names, a type may hold boxes of others (`Map<User, { todo: Todo }[]>`).
    const names = new Set<string>(carried);
    if (this.collectHeld(type, names, 0, new Set())) this.withUnknown.add(type.id);
    return names.size > carried.length ? [...names].sort() : carried;
  }

  /**
   * A library's type made of some fields of a schema type (`Omit<Issue, 'body'>`, `Pick<T, K>`, lodash's
   * `PartialObject<T>`, what `omit()` and `pick()` return): an object type whose alias is given the schema type first and
   * whose properties are all fields of it. What it holds is that data, read where it is read. Empty otherwise.
   */
  protected partOfSchemaType(type: Sync.Type): readonly string[] {
    const { TypeFlags } = this.host.backend.sync;
    const object = this.withoutNullish(type);
    // (A mapped type that keeps every field, `Partial<Todo>`, is the data where it is read, and a part where it is made.)
    if (!(object.flags & TypeFlags.Object) || (this.facts.direct(object).length && !object.isMappedType())) return [];
    const source = object.getAliasTypeArguments()[0];
    const typenames = source ? this.facts.direct(this.withoutNullish(source)) : [];
    if (!typenames.length) return [];
    const properties = this.checker.getPropertiesOfType(object);
    const fields = properties.filter((property) => property.name !== '__typename');
    return fields.length && fields.every((property) => typenames.every((typename) => this.schema.field(typename, property.name))) ? typenames : [];
  }

  /**
   * The schema types in a type at any depth of plain objects the code makes around the
   * data, as far as 4 levels: the properties and index signatures of object types, the
   * elements of lists and tuples, and the type arguments of other generic types
   * (`Map<string, { todo: Todo }[]>`). A schema type is not looked into.
   */
  private collectHeld(type: Sync.Type, names: Set<string>, depth: number, seen: Set<number>): boolean {
    if (seen.has(type.id)) return false;
    seen.add(type.id);
    const { TypeFlags } = this.host.backend.sync;
    for (const name of this.facts.carried(type)) names.add(name);
    let hidden = !!(type.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive));
    if (type.flags & TypeFlags.Union) {
      for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) {
        if (this.collectHeld(member, names, depth, seen)) hidden = true;
      }
    } else if (depth < 4 && type.flags & TypeFlags.Object && !this.facts.direct(type).length) {
      for (const child of this.facts.containerChildren(type)) {
        if (this.collectHeld(child, names, depth + 1, seen)) hidden = true;
      }
    }
    return hidden;
  }

  /** Whether an expression is a list of objects the code makes (see `listOfObjects`), whose type says nothing of schema data. */
  protected madeList(node: Ast.Node): boolean {
    return this.facts.isList(this.withoutNullish(this.typeAt(node))) && !!this.resolve(node).page;
  }

  /**
   * A list of objects the code makes, from an array method of a list: `map` with a
   * callback returning object literals, and what keeps the elements of such a list
   * (`filter`, `slice`, `find`, ...). Undefined for anything else.
   */
  protected listOfObjects(call: Ast.CallExpression, receiver: Ast.Node): Value | undefined {
    const member = this.calleeMember(this.skipOuter(call.expression));
    if (!member?.name) return undefined;
    // What the callback makes of each item: an object, or for `flatMap` a list of them.
    const made = (index: number, flat: boolean): Value | undefined => {
      const callback = call.arguments[index] && this.skipOuter(call.arguments[index]);
      if (!callback || !this.isFunctionLiteral(callback)) return undefined;
      const returned = this.returnsOf(callback as FnNode).flatMap((node) => {
        const inner = this.skipOuter(node);
        return flat && inner.kind === this.kind.ArrayLiteralExpression ? (inner as Ast.ArrayLiteralExpression).elements.filter((element) => element.kind !== this.kind.SpreadElement) : [node];
      });
      const value = this.union(returned);
      return value.members || value.lazy ? { ...value, page: true } : undefined;
    };
    // `Array.from(list, (item) => ({ item }))` is `list.map(...)`.
    if (member.name === 'from' && receiver.kind === this.kind.Identifier && (receiver as Ast.Identifier).text === 'Array' && call.arguments.length > 1) {
      const target = this.calleeTarget(call.expression);
      const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
      return !handle || isExternalPath(handle.path) ? made(1, false) : undefined;
    }
    if (!this.mayBeList(receiver)) return undefined;
    if (member.name === 'map' || member.name === 'flatMap') return made(0, member.name === 'flatMap');
    if (!ELEMENT_KEEPERS.has(member.name)) return undefined;
    const list = this.resolve(receiver);
    return list.page ? list : undefined;
  }
}
