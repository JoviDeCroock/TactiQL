/**
 * The functions a value may be: a callee that is a variable, a member, a choice of several (`valueCallees`), and each
 * function a call of it runs.
 */
import type { Passed } from '../analysis-results.ts';
import type { CallLike, FnNode, PropertyValues } from '../analysis-types.ts';
import { ELEMENT, ELEMENT_PARAMETERS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes, type Diagnostic } from '../../diagnostics/diagnostics.ts';
import { same } from '../../shared/node-keys.ts';
import { BoundCallbacks } from './bound-callbacks.ts';

export abstract class FunctionValues extends BoundCallbacks {
  /** A failed comparison by the position of its memo call, for a screen that imports this wrapper. */
  readonly memoProblems = new Map<number, Diagnostic>();
  /** The entries of a `const` Map of the project written out (`new Map([['text', renderText], ...])`) that only reads use (`get`, `has`, `size`, what lists its entries, iterating it: `for…of`, a spread, `Array.from`), here or, exported, in every module that can name it: each pair as written, with its key when that is a literal. `unknown` (with why) for one changed, handed on or not written out; undefined for anything that is no such `const` (in `HeldValues`). */
  protected abstract constMapEntries(receiver: Ast.Node): { pairs: { pair: Ast.Node; key: string | undefined; parts: readonly Ast.Node[] }[] } | PropertyValues | undefined;

  /** The functions a callee may be: as `callbacksIn` finds them, and through `bindingSource` for a name bound by a pattern or a loop. */
  protected functionsCalled(callee: Ast.Node, writes?: Set<Ast.Node>): Passed {
    const node = this.skipOuter(callee);
    // The `run` of one of several actions (`const run = useEither(flag)`, a hook returning `flag ? remove : archive`).
    const actions = node.kind === this.kind.Identifier || node.kind === this.kind.PropertyAccessExpression ? this.actionsOf(node) : undefined;
    if (actions && actions.length > 1) return { fns: actions, params: [] };
    // A function read from a context (`const remove = useContext(Remove)`, `const { remove } = useContext(Actions)`, `actions.remove`): what its providers put there.
    const provided = this.providedFunctions(node);
    if (provided) return provided;
    if (node.kind === this.kind.Identifier && !this.paramPathOf(node) && !this.boundValues(this.declarationOf(node), 0)) {
      const source = this.bindingSource(this.declarationOf(node));
      if (source && 'param' in source) return { fns: [], params: [source.param] };
      if (source && writes) {
        const held = this.valuesAlong(source.expression, source.path);
        for (const item of held.values) writes.add(item);
        if (held.unknown) this.addGetterWrites(held.unknown, source.path.at(-1), writes);
        return { fns: [], params: held.params };
      }
      if (source) return this.functionsAlong(source.expression, source.path);
    }
    return this.callbacksIn(node, writes ? { fns: [], params: [], writes } : undefined);
  }

  /**
   * The functions a callee read from a context may be: what every provider of the context
   * puts in its value there (see `contextFunctions`). Undefined when the callee is not read
   * from a context the compiler finds by its name.
   */
  private providedFunctions(callee: Ast.Node): Passed | undefined {
    const k = this.kind;
    let source: { expression: Ast.Node; path: readonly string[] } | undefined;
    if (callee.kind === k.Identifier) {
      const declaration = this.declarationOf(callee);
      if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).name.kind === k.Identifier &&
          (declaration as Ast.VariableDeclaration).initializer && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
        source = { expression: (declaration as Ast.VariableDeclaration).initializer!, path: [] };
      } else {
        const bound = this.bindingSource(declaration);
        if (bound && 'expression' in bound) source = bound;
      }
    } else if (callee.kind === k.PropertyAccessExpression) {
      const receiver = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
      const name = (callee as Ast.PropertyAccessExpression).name.text;
      // `useContext(Actions).remove(todo)`
      if (receiver.kind === k.CallExpression) source = { expression: receiver, path: [name] };
      const declaration = receiver.kind === k.Identifier ? this.declarationOf(receiver) : undefined;
      if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
        source = { expression: (declaration as Ast.VariableDeclaration).initializer!, path: [name] };
      }
    }
    const read = source && this.skipOuter(source.expression);
    if (!read || read.kind !== k.CallExpression || source!.path.some((segment) => segment === ELEMENT)) return undefined;
    const context = this.contextReadAt(read);
    const declaration = context && this.declarationOf(context.named);
    if (!declaration || declaration.kind !== k.VariableDeclaration || !this.contextBinding(context.named)) return undefined;
    const found = this.host.contextFunctionsOf(declaration as Ast.VariableDeclaration, source!.path);
    return found.fns.length || found.params.length ? found : undefined;
  }

  /** Whether a function value may be one of the project's: its type has a signature declared in the project, or says nothing. */
  protected mayBeProjectFunction(expression: Ast.Node): boolean {
    const type = this.withoutNullish(this.typeAt(expression));
    if (this.isLoose(type)) return true;
    return this.facts.callSignaturesOf(type).some((signature) => !signature.declaration || !isExternalPath(signature.declaration.path));
  }

  /**
   * For `bindersOf`: what is passed for a parameter of a function literal that nothing
   * names, so that only the call it is handed to calls it. A list's iteration callback
   * gets the list's elements (`columns.map((column) => column.cell(todo))`,
   * `Object.values(cells).forEach((cell) => ...)`, `Array.from(list, fn)`), and the list
   * itself as its third parameter. A literal held in a `const` that nothing calls gets
   * nothing. Any other call (a library function: `new Promise((resolve) => ...)`; a
   * function or component of the project, which calls it with what the compiler does not
   * follow back here) gives it something unknown: whether that is an error is for the
   * call of what it gives (`spreadBinders`), by the type of its callee.
   */
  literalBinders(fn: FnNode, index: number, path: readonly string[]): Passed {
    const k = this.kind;
    let holder: Ast.Node = fn;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    const call = holder.parent;
    if (call?.kind === k.CallExpression) {
      // An immediately called function has no declaration to find references to.
      if (same((call as Ast.CallExpression).expression, holder)) return this.callbacksPassed(call as Ast.CallExpression, index, path, true);
      const at = (call as Ast.CallExpression).arguments.findIndex((arg) => same(arg, holder));
      const member = this.calleeMember((call as Ast.CallExpression).expression);
      // `fns.forEach((fn, key, map) => ...)` of a `const` Map written out: its values, its keys, itself.
      if (at === 0 && member?.name === 'forEach' && this.constMapEntries(member.receiver)) {
        if (index > 2) return { fns: [], params: [] };
        return this.functionsAlong(member.receiver, index === 2 ? path : [ELEMENT, index === 0 ? '1' : '0', ...path]);
      }
      if (at === 0 && member?.name && Object.hasOwn(ELEMENT_PARAMETERS, member.name) && this.isListValue(member.receiver)) {
        const element = ELEMENT_PARAMETERS[member.name]!;
        if (element.includes(index)) return this.functionsAlong(member.receiver, [ELEMENT, ...path]);
        // `(item, i, list) => ...`
        if (index === element[element.length - 1]! + 2) return this.functionsAlong(member.receiver, path);
        if (index === element[element.length - 1]! + 1) return { fns: [], params: [] };
      }
      if (at === 1 && index === 0 && member?.name === 'from' && this.isGlobalObject(member.receiver, 'Array')) {
        return this.functionsAlong((call as Ast.CallExpression).arguments[0]!, [ELEMENT, ...path]);
      }
    }
    let named: Ast.Node | undefined = call;
    while (named && (this.isWrapper(named) || named.kind === k.CallExpression)) named = named.parent;
    if (named?.kind === k.VariableDeclaration) return { fns: [], params: [] };
    return { fns: [], params: [], unknown: fn };
  }

  /**
   * For what a call returns (`resolveCall`): every function a callee that does not name its function may be (see
   * `typeOnlyCallee`), with `unknown` where the compiler cannot follow it to each one. Undefined for a callee that
   * names its function.
   */
  protected valueCallees(call: Ast.CallExpression): { fns: readonly FnNode[]; unknown?: Ast.Node } | undefined {
    const flagged = this.typeOnlyCallee(call);
    if (flagged) {
      // (Where following finds no function at all, `R['useBracket']` of a namespace, an `any`: as the checker names it, below,
      // where a call handed schema data is refused (`spreadCallees`) and data of a hook's own query is followed by its callers.)
      const found = this.functionsCalled(flagged);
      if (!found.fns.length) return undefined;
      return { fns: found.fns, unknown: found.unknown ?? (found.params.length ? flagged : undefined) };
    }
    // A callee that names its function, by a name that may hold others too: an alias (`const read = shows.show`, of a
    // method a prototype write replaces), a member of an object literal (`(flag ? a : b).read`). What following the
    // value finds, where it finds more than that function; otherwise the call is of that function.
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    const declared = this.calleeFunction(call);
    // A value whose type is declared apart from its functions (`const pick = flag ? a : b` of `a: Pick`): the checker names
    // a function type, no function. Use every body the value can name, even a single one.
    // (Not a method of the generated schema module, `q.todos()`: what the runtime has.)
    const typed = this.signatureOf(call).declaration;
    if (!declared && typed && !isExternalPath(typed.path) && typed.path !== this.host.generatedPath) {
      const found = this.functionsCalled(callee);
      return !found.unknown && !found.params.length && found.fns.length ? { fns: found.fns } : undefined;
    }
    if (!declared || isExternalPath(declared.getSourceFile().fileName)) return undefined;
    if (callee.kind === k.Identifier) {
      const declaration = this.declarationOf(callee);
      if (!declaration || this.isFnNode(declaration) || declaration.kind === k.ImportSpecifier || declaration.kind === k.ImportClause) return undefined;
    } else if (callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression) {
      let holder: Ast.Node = declared;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const inObject = holder.parent?.kind === k.ObjectLiteralExpression || holder.parent?.parent?.kind === k.ObjectLiteralExpression;
      if (!inObject) return undefined;
    } else return undefined;
    const found = this.functionsCalled(callee);
    if (found.unknown || found.params.length || !found.fns.length) return undefined;
    // A written function type (`const get: () => Todo = () => todo`)
    // names no body. Even a single known function supplies the result here.
    if (found.fns.length === 1 && same(found.fns[0], declared) && typed?.kind !== k.FunctionType &&
      typed?.kind !== k.MethodSignature && typed?.kind !== k.CallSignature) return undefined;
    return { fns: found.fns };
  }

  /**
   * The callee of a call the checker resolves to a function of the project the callee does not name: a value
   * (`fns.values().next().value`, `list[i]`, `make()()`, `(a ? f : g)`, a loop's binding) whose type was made from
   * that function, among others perhaps. Undefined where the callee names the function (`render(todo)`, an alias
   * `const`, an import, an overload) or is a member call (`base.render(todo)`, see `memberImplementations`).
   */
  protected typeOnlyCallee(call: Ast.CallExpression): Ast.Node | undefined {
    const k = this.kind;
    const declared = this.calleeFunction(call);
    if (!declared || isExternalPath(declared.getSourceFile().fileName)) return undefined;
    const callee = this.skipOuter(call.expression);
    if (callee.kind === k.SuperKeyword || callee.kind === k.ThisKeyword) return undefined;
    const named = this.functionFromExpression(callee);
    if (named && same(named, declared)) return undefined;
    // A member call of a method or a property declared in a class or an object (see `memberImplementations`); not a function
    // declared on its own that the member's type was made from (`iterator.next().value`).
    const member = callee.kind === k.PropertyAccessExpression ||
      // (`row[renderRow](todo)` of a method named by a symbol too.)
      (callee.kind === k.ElementAccessExpression && !this.isListValue((callee as Ast.ElementAccessExpression).expression));
    if (member) {
      let holder: Ast.Node | undefined = declared;
      while (holder?.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const parent = holder?.parent;
      const name = declared.kind === k.MethodDeclaration ? this.nameOfProperty((declared as Ast.MethodDeclaration).name)
        : parent?.kind === k.PropertyAssignment || parent?.kind === k.PropertyDeclaration ? this.nameOfProperty((parent as Ast.PropertyAssignment).name)
        : parent && this.isAssignment(parent) ? this.calleeMember(parent.left)?.name : undefined;
      // The member the call reads is the one declared (`shows.show` of `show() {}`), not another whose type was made from it
      // (`[...[shows.show]][Symbol.iterator]().next().value`); a key the compiler cannot name (a symbol) is taken as it.
      const key = callee.kind === k.ElementAccessExpression ? this.skipOuter((callee as Ast.ElementAccessExpression).argumentExpression) : undefined;
      const read = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : this.nameOfProperty(key);
      // A key that may name several members (`box[flag ? 'a' : 'b']`): no member of one name.
      const { TypeFlags } = this.host.backend.sync;
      if (key && read === undefined && !(this.typeAt(key).flags & (TypeFlags.ESSymbolLike))) return callee;
      if ((declared.kind === k.MethodDeclaration || !parent ||
          parent.kind === k.PropertyAssignment || parent.kind === k.PropertyDeclaration || parent.kind === k.ClassDeclaration ||
          parent.kind === k.ClassExpression || parent.kind === k.ObjectLiteralExpression || this.isAssignment(parent)) &&
          (read === undefined || name === undefined || read === name)) return undefined;
    }
    // A function declared with that name in scope (`declare function`, a global a script implements, an overload).
    if (callee.kind === k.Identifier) {
      const declaration = this.declarationOf(callee);
      if (declaration && (this.isFnNode(declaration) || declaration.kind === k.ImportSpecifier || declaration.kind === k.ImportClause)) return undefined;
    }
    return callee;
  }

  /**
   * A function of the project run through `.call()`, `.apply()` or `Reflect.apply()` with a list written out, or `.bind()`
   * (`f.bind(self, a)()`, `const g = f.bind(self); g(todo)`): what each function `f` may be reads of what it is passed
   * is spread on it, as for a direct call, a parameter getting the argument the built-in hands it. Schema data handed as
   * `this` is TACTIQL1055: what a function reads of `this` is not followed. Undefined for any other call, or where `f` is not
   * followed (`spreadCallees` and `bindsData` say so); otherwise the call's arguments it took.
   */
  protected spreadInvoked(call: Ast.CallExpression): { fixed: readonly number[] } | undefined {
    const k = this.kind;
    const bound = this.boundOf(call.expression);
    const invoked = bound ? undefined : this.invokedBy(call);
    if (!bound && !invoked) return undefined;
    const fnNode = bound?.fn ?? invoked!.fn;
    const self = bound ? bound.self : invoked!.self;
    let expanded: (Ast.Node | { spread: Ast.Node })[] | undefined;
    if (bound) expanded = [...this.expandArguments(bound.args), ...this.expandArguments(call.arguments)];
    else if (invoked!.args) expanded = this.expandArguments(invoked!.args);
    else {
      // `.apply(self, [a, b])`: a list written out (or a `const` of one); another list's items cannot be told.
      const member = this.calleeMember(call.expression);
      const list = member?.name === 'apply' && this.isGlobalObject(member.receiver, 'Reflect') ? call.arguments[2] : call.arguments[1];
      if (!list) expanded = [];
      else {
        const items = this.listItems(list);
        expanded = items && !items.some((item) => 'spread' in item) ? items : undefined;
      }
    }
    if (!expanded) return undefined;
    const fns = this.followedFunctions(fnNode);
    if (!fns) return undefined;
    const fixed = call.arguments.map((_, index) => index);
    if (self && (this.carriedAt(self).length || this.mayHoldSchema(self))) {
      const fn = this.text(fnNode);
      this.report('error', codes.callbackUnbound, self,
        `"${this.text(self)}" is schema data handed to "${fn}" as \`this\`, and the compiler does not follow what a function reads of \`this\`, ` +
        `so it cannot be added to the query. Pass it as an argument: give "${fn}" a parameter for it and call \`${fn}(${this.text(self)})\`.`,
        { recipe: 'call-directly' });
      return { fixed };
    }
    // (A function's own `this: T` comes first in its parameters, and gets no argument.)
    const argsFor = (fn: FnNode, index: number) => this.pickArgument(expanded!, this.hasOwnThis(fn) ? index - 1 : index);
    const most = Math.max(expanded.length, ...fns.map((fn) => fn.parameters.length)) + 1;
    this.spreadEach(call, fns, [...Array(most).keys()], argsFor);
    return { fixed };
  }

  /**
   * Whether a `const` holds an array literal that is all it holds: in this module, one no code writes into
   * (`assignedWrite`: a push is a write, handing it on is not); of another module, one no module changes, asked of the
   * host (`importedRegistry`).
   */
  protected unchangedList(variable: Ast.VariableDeclaration): boolean {
    if (!variable.initializer || !this.isConstName(variable.name) || this.skipOuter(variable.initializer).kind !== this.kind.ArrayLiteralExpression) return false;
    return variable.getSourceFile().fileName === this.file ? !this.assignedWrite(variable) : !!this.importedRegistry(variable);
  }

  /** `.apply()`'s list as `expandArguments` reads arguments: the items of one written out (or a `const` of one), else undefined. */
  private listItems(list: Ast.Node): (Ast.Node | { spread: Ast.Node })[] | undefined {
    const k = this.kind;
    let node = this.skipOuter(list);
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      const variable = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration) : undefined;
      if (variable && this.unchangedList(variable)) node = this.skipOuter(variable.initializer!);
    }
    if (node.kind !== k.ArrayLiteralExpression) return undefined;
    const elements = (node as Ast.ArrayLiteralExpression).elements;
    return elements.some((element) => element.kind === k.OmittedExpression) ? undefined : this.expandArguments(elements);
  }

  /** Whether a function declares its own `this: T`, which comes first in its parameters and gets no argument. */
  protected hasOwnThis(fn: FnNode): boolean {
    const first = fn.parameters[0];
    return first?.name.kind === this.kind.Identifier && (first.name as Ast.Identifier).text === 'this';
  }

  /** The functions of the project a value is, each with its code, when the compiler follows it to all of them. */
  protected followedFunctions(value: Ast.Node): FnNode[] | undefined {
    const found = this.functionsCalled(value);
    if (found.unknown || found.params.length || !found.fns.length) return undefined;
    const fns: FnNode[] = [];
    for (const fn of found.fns) {
      const body = this.implementationOf(fn) ?? fn;
      if (!body.body) return undefined;
      if (!fns.some((other) => same(other, body))) fns.push(body);
    }
    return fns;
  }

  /** Calls which need a comparator check, including a partially applied memo. */
  protected memoInputs(memo: Ast.CallExpression): { component: Ast.Node; compare: Ast.Node | undefined; indirect: 'bind' | 'call' | undefined } | undefined {
    if (memo.arguments.length < 2) return undefined;
    let component: Ast.Node = memo.arguments[0]!;
    let compare = this.memoComparator(memo);
    let indirect: 'bind' | 'call' | undefined;
    if (!compare) {
      const method = this.calleeMember(memo.expression)?.name;
      if (method !== 'call' && method !== 'bind') return undefined;
      const invoked = method === 'call' ? this.invokedBy(memo) : this.boundOf(memo);
      if (!invoked?.args?.[0] || !this.facts.callSignaturesOf(this.typeAt(invoked.fn)).some((s) => this.isMemoSignature(s))) return undefined;
      component = invoked.args[0];
      compare = invoked.args[1];
      // A bound component is absent from the later call. A callable receiver can be
      // mistaken for the component by the walk of a library wrapper's arguments.
      if (method === 'bind' || (invoked.self && !this.absentMemoArgument(invoked.self))) indirect = method;
    }
    if (!indirect && (!compare || this.absentMemoArgument(compare) || this.isObjectIs(compare))) return undefined;
    return { component, compare, indirect };
  }

  /**
   * React calls the comparator with the component's props on updates. Its reads have no spread in the component.
   * Check at memo itself: a function imported, aliased or picked at run time need not know it is a comparator.
   * A local read already diagnosed by `comparatorWhy` has the more precise location.
   */
  protected checkMemoComparators(calls: readonly CallLike[]): void {
    const k = this.kind;
    for (const call of calls) {
      if (call.kind !== k.CallExpression) continue;
      const memo = call as Ast.CallExpression;
      const inputs = this.memoInputs(memo);
      if (!inputs) continue;
      const { component, compare, indirect } = inputs;
      const data = new Map<string, Sync.Type[]>();
      const spread = new Set<string>();
      // Use the component's props even if the comparator accepts a wider type, or has no body we can see.
      for (const signature of this.facts.callSignaturesOf(this.typeAt(indirect === 'bind' ? component : call))) {
        if (!signature.parameters.length) continue;
        for (const props of this.unionMembers([this.facts.parameterType(signature, 0)])) {
          // <Row {...todo} /> with Row(props: Todo). Reading props.done is
          // itself a field read, even when it is compared only by identity.
          for (const type of this.facts.direct(props)) spread.add(type);
          // A whole object guarantees no field. A Pick or Omit already asks for its scalar fields at the
          // place the data is passed (spreadPassThrough), but its object fields still need a fragment.
          for (const slot of this.recordSlots(props)) data.set(slot.name, []);
          for (const name of new Set(this.projectedSlots(props).map((slot) => slot.path[0]!))) {
            const type = this.facts.propertyType(props, name);
            const prior = data.get(name);
            if (!prior || prior.length) data.set(name, type ? [...(prior ?? []), this.withoutNullish(type)] : []);
          }
        }
      }
      if (!data.size && !spread.size) continue;
      if (indirect) {
        this.memoProblems.set(memo.pos, this.report('error', codes.callbackUnbound, memo.expression,
          `Cannot follow the component and its comparator through memo.${indirect}(). Call memo directly: ` +
          `\`memo(${this.shortText(component)}, compare)\`.`, { recipe: 'call-directly' }));
        continue;
      }
      if (!compare) continue;
      const fns = this.followedFunctions(compare);
      let blocked: Ast.Node | undefined;
      if (fns) {
        for (const fn of fns) {
          const local = fn.getSourceFile() === this.sourceFile && this.diagnostics.find((d) =>
            d.recipe === 'compare-a-prop' && d.start >= fn.pos && d.end <= fn.end);
          if (local) {
            this.memoProblems.set(memo.pos, local);
            continue;
          }
          blocked = this.comparatorUse(fn, data, [...spread]);
          if (blocked) break;
        }
        if (!blocked) continue;
      }
      const where = blocked?.getSourceFile();
      const reason = blocked ? 'Cannot follow this use of query data' : 'Cannot see every function this comparison may run';
      this.memoProblems.set(memo.pos, this.report('error', codes.untraceable, compare, `${reason}. ${this.comparatorMessage(component, this.shortText(compare))}.`, {
        recipe: 'compare-a-prop',
        related: blocked && where ? [this.host.locate(where.fileName, blocked.getStart(where), blocked.end, 'The comparator uses the data here.')] : undefined,
      }));
    }
  }

  /** Do not treat a parameter named undefined as the absence of a comparator. */
  private absentMemoArgument(node: Ast.Node, depth = 0): boolean {
    const value = this.skipOuter(node);
    if (value.kind === this.kind.NullKeyword || value.kind === this.kind.VoidExpression || this.isGlobalObject(value, 'undefined')) return true;
    if (value.kind !== this.kind.Identifier || depth >= 4) return false;
    const declaration = this.declarationOf(value);
    if (declaration?.kind !== this.kind.VariableDeclaration) return false;
    const variable = declaration as Ast.VariableDeclaration;
    return !!variable.initializer && this.isConstName(variable.name) && this.absentMemoArgument(variable.initializer, depth + 1);
  }

  private isObjectIs(node: Ast.Node): boolean {
    const method = this.calleeMember(node);
    return method?.name === 'is' && this.isGlobalObject(method.receiver, 'Object');
  }

  /** First use that may read inside a data prop. Equality can inspect the object itself, and other props are ordinary values. */
  private comparatorUse(fn: FnNode, data: ReadonlyMap<string, Sync.Type[]>, spread: readonly string[]): Ast.Node | undefined {
    const k = this.kind;
    const readsField = (name: string | undefined) => spread.some((type) => name === undefined || !!this.schema.field(type, name));
    const props = new Set<string>();
    const values = new Map<string, string>();
    for (const parameter of fn.parameters) {
      const name = parameter.name;
      if (parameter.dotDotDotToken) return parameter;
      if (name.kind === k.Identifier) props.add((name as Ast.Identifier).text);
      else if (name.kind === k.ObjectBindingPattern) {
        for (const element of (name as Ast.ObjectBindingPattern).elements) {
          const key = this.nameOfProperty(element.propertyName ?? element.name);
          if (!key || element.dotDotDotToken || readsField(key)) return element;
          if (!data.has(key)) continue;
          if (element.name?.kind !== k.Identifier) return element;
          values.set((element.name as Ast.Identifier).text, key);
        }
      } else return name;
    }
    let blocked: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (blocked) return;
      if (node.kind === k.Identifier && !this.isDeclarationName(node)) {
        const name = (node as Ast.Identifier).text;
        if (name === 'arguments' && fn.kind !== k.ArrowFunction) blocked = node;
        if (props.has(name) || values.has(name)) {
          let value = this.outermost(node);
          let prop = values.get(name);
          const member = value.parent && this.calleeMember(value.parent);
          if (props.has(name) && member && same(member.receiver, node)) {
            prop = member.name;
            if (readsField(prop)) {
              blocked = value.parent;
              return;
            }
            if (prop !== undefined && !data.has(prop)) return;
            value = this.outermost(value.parent!);
          }
          const parent = value.parent;
          const projected = prop === undefined ? undefined : data.get(prop);
          if (projected?.length && parent) {
            const field = this.calleeMember(parent);
            if (field?.name && same(field.receiver, this.skipOuter(value)) && projected.every((type) => {
              const found = this.facts.propertyType(type, field.name!);
              return found && this.primitiveType(found);
            })) return;
          }
          if (parent?.kind === k.BinaryExpression &&
              [k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken].includes((parent as Ast.BinaryExpression).operatorToken.kind)) return;
          if (parent?.kind === k.CallExpression) {
            const call = parent as Ast.CallExpression;
            if (this.isObjectIs(call.expression) && !same(value, call.expression)) return;
          }
          blocked = value;
        }
      }
      node.forEachChild(visit);
    };
    for (const parameter of fn.parameters) visit(parameter);
    if (fn.body) visit(fn.body);
    return blocked;
  }
}
