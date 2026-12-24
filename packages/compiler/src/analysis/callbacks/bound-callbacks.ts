/**
 * Functions handed to code of the project that calls them with schema data (`bindCallbacks`, `callbacksIn`): each is
 * bound to the parameter it is called through, and what it reads is selected on what it is called with.
 */
import type { Member, Passed } from '../analysis-results.ts';
import type { CallLike, FnNode, Input, ParamPath, PropertyValues, Value } from '../analysis-types.ts';
import { ANY_MEMBER, CALLS_DEEP, ELEMENT, EMPTY, MAX_CALLBACK_HOPS, PROTOTYPE, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { ReturnedFunctions } from './returned-functions.ts';

export abstract class BoundCallbacks extends ReturnedFunctions {
  /**
   * Of `feeds`, the modules this one passes functions to that they call with schema data
   * (`<Row onSelect={pick} />`): their fragments spread what those functions read, whatever
   * this module's own fragments hold (see scope.ts).
   */
  readonly callbackFeeds = new Set<string>();

  /** `heldCallbackPaths`, by type id and depth. */
  private heldPaths = new Map<string, string[][]>();

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** Where code of this module writes into a `const` list or object, or into its items: an assignment, update or `delete` on a path from it (`cells.done = ...`), a method that adds to it, a built-in that changes its argument, or a second name for it that is assigned (followed through `const` names). Unlike `listWrite`, a use the compiler does not recognise as a read (handing it on in an object, returning it) is no write: for what a property of it holds (`propertyValues`), where what is handed on is checked where it lands. With `own`, not a member written right on one of its names or a built-in's write onto it (`r.render = f`, `Object.setPrototypeOf(r, P)`): what `writtenMembers` follows for the binding (in `HeldValues`). */
  protected abstract mayBeOtherModule(receiver: Ast.Node, name: string): boolean;
  /** The values an expression may pick out of a list or an object written out in the project: `columns[i]` (any element), `cellByKey[key]` (each property its key may name), `columns.find(...)`, `columns.at(-1)`, `config.columns`. Undefined when it picks nothing such (in `PickedValues`). */
  protected abstract pickedValues(node: Ast.Node, depth: number): PropertyValues | undefined;
  /** The component a higher-order component of the project wraps, when the call is one that renders it with the same props: `withLogging(Item)` where `withLogging(Inner)` returns a function `(props) => ... <Inner {...props} /> ...` that uses `props` for nothing else. It then stands for the component itself, fragments included (in `Actions`). */
  protected abstract transparentlyWrapped(call: Ast.CallExpression): Ast.Node | undefined;
  /** Whether a call of the project may write into what it is passed at `index`: a function it runs writes through that parameter (`held.read = ...`), or it runs a value the compiler cannot follow to each function. Not a library's (in `ListWrites`). */
  protected abstract writesThrough(call: Ast.CallExpression | Ast.NewExpression, index: number): boolean;
  /** Whether a `const` holds an array literal that is all it holds (in `FunctionValues`). */
  protected abstract unchangedList(variable: Ast.VariableDeclaration): boolean;
  /** TACTIQL1055 for a call with schema data of a callee that may be a function the compiler does not find (in `CalledValues`). */
  protected abstract reportUnresolved(call: Ast.CallExpression | Ast.TaggedTemplateExpression, unknown: Ast.Node): void;

  /** Records a module this one passes functions to that it calls with schema data (see `callbackFeeds`). */
  private feedCallbacks(target: FnNode): void {
    const file = target.getSourceFile().fileName;
    this.feeds.add(file);
    this.callbackFeeds.add(file);
  }

  /**
   * For `functionMemberNames`: whether an `Object.assign` whose sources are not written out may copy a function onto its
   * target, by the sources' types (a property or an index typed as a function, or a type that does not say). Schema data
   * gives none of the project's: a field with arguments is read by a call of the runtime's. Any other write under a name
   * the compiler cannot tell may.
   */
  private assignGivesFunction(entry: Member): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const call = entry.member;
    if (entry.value || call.kind !== k.CallExpression) return true;
    const callee = this.skipOuter((call as Ast.CallExpression).expression);
    if (callee.kind !== k.PropertyAccessExpression || (callee as Ast.PropertyAccessExpression).name.text !== 'assign') return true;
    const mayBeFunction = (type: Sync.Type, depth: number): boolean => {
      const member = this.withoutNullish(type);
      if (depth > 4 || this.isLoose(member)) return true;
      if (member.flags & TypeFlags.Union) return (member as Sync.UnionOrIntersectionType).getTypes().some((each) => mayBeFunction(each, depth + 1));
      return this.facts.callSignaturesOf(member).length > 0 || member.getSymbol()?.name === 'Function';
    };
    const gives = (type: Sync.Type, depth: number): boolean => {
      const source = this.withoutNullish(type);
      if (depth > 4 || this.isLoose(source)) return true;
      if (source.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
        return (source as Sync.UnionOrIntersectionType).getTypes().some((each) => gives(each, depth + 1));
      }
      if (!(source.flags & TypeFlags.Object)) return false;
      const declarations = source.getSymbol()?.declarations ?? [];
      if (declarations.length && declarations.every((handle) => handle.path === this.host.generatedPath)) return false;
      if (this.checker.getIndexInfosOfType(source).some((info) => mayBeFunction(info.valueType, 0))) return true;
      return this.facts.typesOfSymbols(this.checker.getPropertiesOfType(source)).some((property) => mayBeFunction(property, 0));
    };
    return (call as Ast.CallExpression).arguments.slice(1).some((source) => source.kind === k.SpreadElement || gives(this.typeAt(source), 0));
  }

  /**
   * The names of the members this module writes (see `membersNamed`) that may hold a
   * function: a call of a member of that name elsewhere may run it (`memberImplementations`),
   * in a module that need not import this one. For questions about one part of the project
   * (see scope.ts).
   */
  functionMemberNames(): string[] {
    this.membersNamed('');
    const entries = [...this.members!.values()].flat();
    this.prefetchTypes(entries.flatMap((entry) => (entry.value ? [entry.value] : [])));
    const names = new Set<string>();
    const holds = (entry: Member) => {
      const found = this.memberFunctions(entry);
      return found.fns.length > 0 || found.params.length > 0 || !!found.unknown;
    };
    for (const [name, list] of this.members!) {
      if (name !== ANY_MEMBER && name !== PROTOTYPE) {
        if (list.some(holds)) names.add(name);
        continue;
      }
      // A member written under a name the compiler cannot tell, or a prototype set: a call runs it when its
      // receiver's type admits the object's (`memberImplementations`), so the call names a member of that type
      // (or of the prototype's). An object of a type that names none, or `any`: the name itself, which no text holds.
      for (const entry of list) {
        // An object that never leaves its binding: no call elsewhere receives it. `Object.assign(target, todo)`: what
        // it copies are the sources' own properties, none of which is a function when their types say so.
        if (entry.local?.() || (name === ANY_MEMBER && (!holds(entry) || !this.assignGivesFunction(entry)))) continue;
        // The object's type, the prototype's, and the object as the built-in returns it (`Object.assign({}, props)`:
        // `{} & typeof props`; `Object.setPrototypeOf` returns `any`, which says nothing).
        const types = [this.holderType(entry), ...(name === PROTOTYPE && entry.value ? [this.withoutNullish(this.typeAt(entry.value))] : [])];
        const returned = name === ANY_MEMBER && entry.member.kind === this.kind.CallExpression ? this.withoutNullish(this.typeAt(entry.member)) : undefined;
        const propertyNames = (type: Sync.Type | undefined) => (type && !this.isLoose(type) ? this.checker.getPropertiesOfType(type).map((property) => property.name) : []);
        const named = [...types, returned].flatMap(propertyNames);
        if (!named.length || types.some((type) => type && this.isLoose(type))) names.add(name);
        for (const each of named) names.add(each);
      }
    }
    return [...names];
  }

  /**
   * The contexts this module provides (`<Ctx value={...}>`, `<Ctx.Provider value={...}>`) whose
   * value may hold a function that takes schema data: a reader that calls it runs what this
   * module puts there (`contextFunctionsOf`), wherever the reader is. For questions about one
   * part of the project (see scope.ts).
   */
  providedFunctionContexts(): Ast.VariableDeclaration[] {
    const k = this.kind;
    const { ObjectFlags, TypeFlags } = this.host.backend.sync;
    const out: Ast.VariableDeclaration[] = [];
    // Whether a value of a type may be or hold a function called with schema data, a few levels down.
    const holds = (type: Sync.Type, depth: number): boolean => {
      const value = this.withoutNullish(type);
      if (this.isLoose(value)) return true;
      if (value.flags & TypeFlags.Union) return (value as Sync.UnionOrIntersectionType).getTypes().some((member) => holds(member, depth));
      if (this.facts.callSignaturesOf(value).length) return this.fixedDataParameters(value).length > 0;
      if (!(value.flags & TypeFlags.Object) || this.facts.carried(value).length) return false;
      if (depth > 3) return true;
      return this.checker.getPropertiesOfType(value).some((property) => {
        const held = this.facts.propertyType(value, property.name);
        return !!held && holds(held, depth + 1);
      });
    };
    for (const node of this.prepare().calls) {
      const named = this.providerNamed(node);
      const declaration = named && this.declarationOf(named);
      if (declaration?.kind !== k.VariableDeclaration || out.some((other) => same(other, declaration))) continue;
      const variable = declaration as Ast.VariableDeclaration;
      if (!this.isContextCreation(variable.initializer)) continue;
      const type = this.typeAt(variable.name);
      const reference = type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference;
      const [value] = reference ? this.facts.typeArguments(type) : [];
      if (!value || holds(value, 0)) out.push(variable);
    }
    return out;
  }

  /** A call of a callback parameter with schema data of fixed types: `onSelect(todo)`, `props.renderItem(item)`. */
  protected callbackSlot(node: CallLike): { param: ParamPath; fixed: readonly number[] } | undefined {
    const k = this.kind;
    if (node.kind !== k.CallExpression) return undefined;
    const callee = (node as Ast.CallExpression).expression;
    const inner = this.skipOuter(callee);
    if (inner.kind === k.PropertyAccessExpression) {
      // A method of schema data or of a list (`todo.comments(...)`, `props.todos.map(...)`) is no callback.
      const receiver = this.typeAt((inner as Ast.PropertyAccessExpression).expression);
      if (this.facts.direct(receiver).length || this.isListValue((inner as Ast.PropertyAccessExpression).expression)) return undefined;
    }
    const param = this.paramPathOf(callee);
    if (!param?.fn.body) return undefined;
    const fixed = this.fixedDataParameters(this.typeAt(callee));
    return fixed.length ? { param, fixed } : undefined;
  }

  /** What a call passes for a parameter of the function it calls: argument `index`, then `path` into it. */
  private passedAt(call: Ast.CallExpression, index: number, path: readonly string[]): Value {
    return this.passedIn(this.argumentsAt(call, index), path);
  }

  /** What the arguments `args` pass at `path` into them. */
  protected passedIn(args: readonly Ast.Node[], path: readonly string[]): Value {
    const values = args.map((arg) => {
      let value = this.resolve(arg);
      for (const segment of path) {
        if (value.why && !value.targets.length) break;
        value = this.memberOf(value, segment, arg, undefined);
      }
      return value;
    });
    return values.length ? this.mergeLost(values) : EMPTY;
  }

  /**
   * What a call may pass as its parameter `index`: the argument there, the element of a
   * spread array written out (`cb(...[a, b])`, `const args = [a] as const; cb(...args)`),
   * and from a spread of anything else on, any element of it or any argument after it.
   */
  protected argumentsAt(call: Ast.CallExpression | Ast.NewExpression, index: number): Ast.Node[] {
    return this.pickArgument(this.expandArguments(call.arguments ?? []), index);
  }

  /** Arguments as `argumentsAt` reads them: each one, the elements of a spread list written out, `{ spread }` for any other. */
  protected expandArguments(args: readonly Ast.Node[]): (Ast.Node | { spread: Ast.Node })[] {
    const k = this.kind;
    const expanded: (Ast.Node | { spread: Ast.Node })[] = [];
    for (const arg of args) {
      if (arg.kind !== k.SpreadElement) {
        expanded.push(arg);
        continue;
      }
      let list = this.skipOuter((arg as Ast.SpreadElement).expression);
      if (list.kind === k.Identifier) {
        const declaration = this.declarationOf(list);
        const variable = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration) : undefined;
        if (variable && this.unchangedList(variable)) list = this.skipOuter(variable.initializer!);
      }
      const elements = list.kind === k.ArrayLiteralExpression ? (list as Ast.ArrayLiteralExpression).elements : undefined;
      if (elements && !elements.some((element) => element.kind === k.SpreadElement || element.kind === k.OmittedExpression)) expanded.push(...elements);
      else expanded.push({ spread: (arg as Ast.SpreadElement).expression });
    }
    return expanded;
  }

  /** What `expanded` arguments may pass as parameter `index` (see `argumentsAt`). */
  protected pickArgument(expanded: readonly (Ast.Node | { spread: Ast.Node })[], index: number): Ast.Node[] {
    if (index < 0) return [];
    const unknown = expanded.findIndex((arg) => 'spread' in arg);
    if (unknown < 0 || index < unknown) {
      const arg = expanded[index];
      return arg && !('spread' in arg) ? [arg] : [];
    }
    return expanded.slice(unknown).map((arg) => ('spread' in arg ? arg.spread : arg));
  }

  /**
   * `onSelect(todo)`, where `onSelect` is a parameter: the fragments of every function
   * the project binds to it (`<Row onSelect={(t) => ...} />`, found through `bindersOf`)
   * are spread on what is passed, merged into it when the document is linked. What the
   * declared parameter types name structurally is selected here too.
   */
  protected spreadBinders(call: Ast.CallExpression, param: ParamPath, fixed: readonly number[]): void {
    const binders = this.host.bindersOf(param.fn, param.index, param.path);
    if (binders.overflow) {
      this.report('error', codes.callbackUnbound, call.expression,
        `"${this.text(call.expression)}" is passed on through more than ${MAX_CALLBACK_HOPS} components or functions before it gets here, which the ` +
        'compiler does not follow, so what the functions passed for it read cannot be added to the query. Pass the callback on fewer times.', { recipe: 'pass-fewer-times' });
    } else if (binders.unknown && this.mayBeProjectFunction(call.expression)) {
      this.reportUnresolved(call, binders.unknown);
      return;
    }
    this.spreadEach(call, binders.fns, fixed);
    const signature = this.checker.getResolvedSignature(call);
    for (const index of fixed) {
      for (const arg of this.argumentsAt(call, index)) this.sink(arg, this.facts.parameterType(signature, index), undefined);
    }
  }

  /**
   * What calling a callback parameter returns (`const picked = props.pick(todos)`): what
   * each function bound to it returns of its parameters, replayed on what this call
   * passes. Data a bound function gets from elsewhere cannot be added to, so it is an
   * error. With no function bound in the project, the result can only be checked by the
   * development guard: it reads from what this call passes, as a library function's would.
   */
  protected callbackResult(call: Ast.CallExpression, param: ParamPath): Value {
    const typenames = this.carriedAt(call);
    if (!typenames.length && !this.typeHolds(this.typeAt(call))) return EMPTY;
    const values: Value[] = [];
    for (const fn of this.host.bindersOf(param.fn, param.index, param.path).fns) {
      for (const returned of this.host.summaryFor(fn)) {
        if (returned.kind === 'opaque' || returned.kind === 'query') {
          if (returned.kind === 'opaque' && returned.why === REPORTED) return { targets: EMPTY.targets, why: REPORTED };
          const at = this.host.position(fn);
          // (A reason that says the same again is left out.)
          const why = returned.kind === 'opaque' && !returned.why.includes('does not get through its parameters') ? ` (${returned.why})` : '';
          this.report('error', codes.callbackReturn, call,
            `"${this.text(call.expression)}" returns what the function passed for it returns, and the one at ${at} returns data it does not ` +
            `get through its parameters${why}, so the fields read from the result here cannot ` +
            `be added to its query. Return data from what "${this.text(call.expression)}" is called with, or read the fields in that function.`,
            { recipe: 'return-from-parameters' });
          return { targets: EMPTY.targets, why: REPORTED };
        }
        values.push(this.fromReturned(returned, call, fn, []));
      }
    }
    if (values.length) return this.mergeLost(values);
    const passed = this.returnSources(call.arguments);
    if (typeof passed === 'string') return { targets: EMPTY.targets, why: passed };
    const targets = this.compatible(this.union(passed).targets, typenames);
    return targets.length ? { targets } : EMPTY;
  }

  /**
   * A callback parameter handed on (`todos.forEach(visit)`, `items.map(renderItem)`,
   * `<List items={todos} renderItem={renderItem} />` with a generic `List`): the callee
   * can only call it with what it is given here, so the fragments of the functions bound
   * to it are spread on that. A project function that calls it with data of fixed types
   * finds the functions bound to it itself, through this call (see `callbacksPassed`).
   */
  protected passCallbacks(node: CallLike, inputs: readonly Input[], receiver: Ast.Node | undefined): void {
    const k = this.kind;
    let target: FnNode | undefined | null = null;
    for (const input of inputs) {
      if (input.spread) continue;
      const expression = this.skipOuter(input.expression);
      if (expression.kind !== k.Identifier && expression.kind !== k.PropertyAccessExpression && expression.kind !== k.CallExpression) continue;
      const param = this.paramPathOf(expression);
      if (!param?.fn.body) continue;
      const fixed = this.fixedDataParameters(this.typeAt(input.expression));
      if (!fixed.length) continue;
      if (target === null) target = this.calleeFunction(node);
      const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, input.name, input.expression);
      if (target && declared && this.fixedDataParameters(declared).length) {
        this.feedCallbacks(target);
        continue;
      }
      // `useCallback(onSelect, [onSelect])` is the callback itself (see `paramPathOf`).
      if (this.isCallLike(node) && this.hookName(this.skipOuter(node.expression)) === 'useCallback') continue;
      if (!declared || this.isLoose(this.withoutNullish(this.constraintOf(declared)))) continue;
      const binders = this.host.bindersOf(param.fn, param.index, param.path).fns;
      if (!binders.length) continue;
      const callee = this.calleeText(node);
      const label = this.text(input.expression);
      const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(this.skipOuter(other.expression)));
      const sources = [receiver, ...others.map((other) => other.expression)].filter((other): other is Ast.Node => !!other && this.carriedAt(other).length > 0);
      if (!sources.length) {
        this.report('error', codes.callbackData, input.expression,
          `"${callee}" may call "${label}" with data from anywhere: nothing passed to it alongside carries the data, and its code is out of sight ` +
          `or does not say which data it passes. Call "${label}" here with the data, or pass it to a function of this project that does.`, { recipe: 'call-where-data' });
        continue;
      }
      const value = this.union(sources);
      if (!value.targets.length) {
        this.untraceable(input.expression, value.why);
        continue;
      }
      for (const fn of binders) {
        const entry = this.host.entryFor(fn);
        for (const slot of entry?.slots ?? []) this.addSpread(value.targets, slot, entry!, input.expression, undefined, true);
      }
    }
  }

  /**
   * Functions handed to a project function that calls them with schema data of fixed
   * types (`onSelect={(todo) => ...}`): that function's side spreads what they read
   * where it calls them (see `spreadBinders`), finding them through `callbacksPassed`.
   * What it cannot find there is an error here, or its reads would not be fetched.
   */
  protected bindCallbacks(node: CallLike, inputs: readonly Input[]): void {
    const { TypeFlags } = this.host.backend.sync;
    const k = this.kind;
    let target: FnNode | undefined | null = null;
    // Function literals handed to calls are not among the inputs (see `spreadsFor`).
    const literals: Input[] = this.isCallLike(node)
      ? (node.arguments ?? []).flatMap((arg, index) => (this.isFunctionLiteral(this.skipOuter(arg)) ? [{ index, name: undefined, expression: arg, spread: false }] : []))
      : [];
    const callable = (expression: Ast.Node) => {
      const type = this.typeAt(expression);
      return !!(type.flags & (TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection)) && !this.carriedAt(expression).length &&
        this.facts.callSignaturesOf(type).length > 0;
    };
    // Objects that may hold functions: their properties are checked whole. An argument, or
    // a JSX attribute (`<Row formatter={formatter} />`).
    const holding = (expression: Ast.Node) => {
      if (this.isFunctionLiteral(this.skipOuter(expression))) return false;
      const type = this.withoutNullish(this.typeAt(expression));
      // An `any` may hold any function where the callee expects one.
      if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
      // (`Object.assign({ n: 1 }, { render })` is an intersection of the objects it merges.)
      return !!(type.flags & (TypeFlags.Object | TypeFlags.Intersection)) && !this.carriedAt(expression).length && !this.facts.callSignaturesOf(type).length;
    };
    const holders: { expression: Ast.Node; index: number; name: string | undefined }[] = this.isCallLike(node)
      ? (node.arguments ?? []).flatMap((arg, index) => (arg.kind !== k.SpreadElement && holding(arg) ? [{ expression: arg, index, name: undefined }] : []))
      : inputs.flatMap((input) => (!input.spread && input.name !== undefined && holding(input.expression) ? [{ expression: input.expression, index: input.index, name: input.name }] : []));
    if (holders.length) {
      target = this.calleeFunction(node);
      if (target) this.bindHeldCallbacks(node, target, holders);
    }
    // Lists handed to a function of this project: callbacks in their items.
    const lists = inputs.filter((input) => !input.spread && !this.primitiveOnly(input.expression) && !this.isFunctionLiteral(this.skipOuter(input.expression)));
    if (lists.length) {
      if (target === null) target = this.calleeFunction(node);
      if (target) for (const input of lists) if (this.facts.isList(this.withoutNullish(this.typeAt(input.expression)))) this.bindListedCallbacks(node, target, input);
    }
    for (const input of [...inputs, ...literals]) {
      const expression = this.skipOuter(input.expression);
      // A spread in an argument is part of the object `bindHeldCallbacks` checks.
      if (input.spread && this.isCallLike(node)) continue;
      // A property a later one overrides is never called.
      if (input.name !== undefined && this.isCallLike(node) && this.overridden(input.expression)) continue;
      if (input.spread) {
        if (expression.kind === k.ObjectLiteralExpression) continue; // its properties are followed one by one
        const param = this.paramPathOf(expression);
        if (target === null) target = this.calleeFunction(node);
        if (!target) return;
        if (param) {
          this.feedCallbacks(target);
          continue;
        }
        // A spread the compiler cannot follow must not hand over a callback of fixed data.
        const given = this.withoutNullish(this.typeAt(input.expression));
        if (!(given.flags & TypeFlags.Object)) continue;
        // Properties written after the spread override what it passes.
        const later = new Set(inputs.slice(inputs.indexOf(input) + 1).filter((other) => other.index === input.index).map((other) => other.name));
        for (const property of this.checker.getPropertiesOfType(given)) {
          if (later.has(property.name)) continue;
          const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, property.name, input.expression);
          if (!declared || !this.fixedDataParameters(declared).length) continue;
          this.report('error', codes.callbackUnbound, input.expression,
            `Cannot see which function "${this.text(input.expression)}" passes as "${property.name}": "${this.calleeText(node)}" calls it with ` +
            `schema data, and what that function reads has to be added to the query. Pass "${property.name}" explicitly after the spread: a ` +
              'function written here or declared in this project. When it calls one whose code is out of sight, that one takes only what it ' +
              `needs: an id, or a type with the fields it reads (${this.pickOf(declared)}).`, { recipe: 'pass-callback-explicitly' });
        }
        continue;
      }
      if (this.isFunctionLiteral(expression) ? false : !callable(input.expression)) continue;
      if (target === null) target = this.calleeFunction(node);
      if (!target) return;
      const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, input.name, input.expression);
      if (!declared || !this.fixedDataParameters(declared).length) continue;
      const passed = this.callbacksIn(input.expression);
      if (passed.fns.length || passed.params.length) this.feedCallbacks(target);
      const callee = this.calleeText(node);
      const label = input.name === undefined ? `argument ${input.index + 1}` : `"${input.name}"`;
      // Each part it cannot see into, at that part (`flag ? made() : madeOther()`: both): an error on one branch says
      // nothing of the other.
      for (const unknown of passed.unknowns ?? (passed.unknown ? [passed.unknown] : [])) {
        const local = unknown.getSourceFile().fileName === this.file;
        const what = local ? `"${this.codeLine(unknown)}"` : `"${this.foreignText(unknown)}" (${this.host.position(unknown)})`;
        // Picked from an object of this module written out (`handlers[kind]!`): by a key typed as its names, each function it may
        // be is followed (`cells[key](todo)`), once the object's own type no longer lets it hold others (Record<string, ...>).
        const picked = local ? this.pickedFromWritten(unknown) : undefined;
        const instead = picked
          ? `Pick it by a key typed as the names of "${picked.object}" (${picked.key} as keyof typeof ${picked.object})` +
            `${picked.typed ? `, and declare "${picked.object}" without its type, which lets it hold any key (each function's parameter typed instead)` : ''}: the compiler then adds what each ` +
            `function it may be reads (${label.replaceAll('"', '')}={${picked.object}[${picked.key} as keyof typeof ${picked.object}]}).`
          : 'Pass a function written here or declared in this project, or a prop of this component; a function written here that calls ' +
            `one out of sight hands it only what it needs (an id), or that function takes only the fields it reads (${this.pickOf(declared)}).`;
        this.report('error', codes.callbackUnbound, local ? unknown : input.expression,
          `Cannot see which function ${what} is: "${callee}" calls what is passed as ${label} with schema data, and what ` +
          `that function reads has to be added to the query. ${instead}`, { recipe: 'pass-function-written' });
      }
      if (!passed.fns.length) continue;
      const found = this.host.bindersOf(target, input.index, input.name === undefined ? [] : [input.name]);
      for (const fn of passed.fns) {
        if (found.fns.some((other) => same(other, fn) && other.getSourceFile().fileName === fn.getSourceFile().fileName)) continue;
        // A tag held by a const of the function or module (`const Row = rows[density] ?? Compact`): the component or components it holds,
        // by their names.
        const held = found.overflow ? undefined : this.heldComponents(callee, node);
        if (held && held.names.length > 1) {
          const [first, second] = held.names;
          this.report('error', codes.callbackUnbound, input.expression,
            `"${callee}" calls what is passed as ${label} with schema data, but "${callee}" is picked when the program runs ` +
              `("${held.text}"), and the compiler cannot connect this call to the code of each component it may be, so what this function ` +
              `reads would not be fetched. Render each component by its name where it is picked (\`... ? <${first} ... /> : <${second} ... />\`).`,
            { recipe: 'render-each-by-name' });
          break;
        }
        const named = held?.names.length === 1 ? held.names[0]! : callee;
        this.report('error', codes.callbackUnbound, input.expression,
          found.overflow
            ? `"${callee}" passes what it gets as ${label} on through more than ${MAX_CALLBACK_HOPS} components or functions, which the compiler ` +
              'does not follow, so what this function reads cannot be added to the query. Pass the callback on fewer times.'
            : `"${callee}" calls what is passed as ${label} with schema data, but the compiler cannot connect this call of "${callee}" to its code ` +
              `(it is called through a variable or a wrapper written in this project), so what this function reads would not be fetched. ` +
              `Call or render "${named}" by its name.`, { recipe: found.overflow ? 'pass-fewer-times' : 'render-component-name' });
        break;
      }
    }
  }

  /**
   * Objects handed to a project function that calls functions held in them with schema
   * data (`pick({ onSelect })`, `pick(handlers)`): each such property is found as
   * `callbacksPassed` finds it (see `propertyValues`), and what the compiler cannot see
   * into is an error, or what the function there reads would not be fetched.
   */
  private bindHeldCallbacks(call: CallLike, target: FnNode, holders: readonly { expression: Ast.Node; index: number; name: string | undefined }[]): void {
    const { TypeFlags } = this.host.backend.sync;
    const callee = this.calleeText(call);
    const check = (arg: Ast.Node, type: Sync.Type | undefined, depth: number): void => {
      // (A list's items are `bindListedCallbacks`'s; its methods are no callbacks it holds: `todos={[]}`.)
      if (!type || !(type.flags & TypeFlags.Object) || this.facts.callSignaturesOf(type).length || this.carriedAt(arg).length || this.facts.isList(type)) return;
      const properties = this.checker.getPropertiesOfType(type);
      this.facts.prefetchCallbacks(type, properties);
      for (const property of properties) {
        const declared = this.facts.propertyType(type, property.name);
        const held = declared && this.withoutNullish(declared);
        if (!held) continue;
        this.noteGetterReader(call, target, held);
        if (!this.fixedDataParameters(held).length) {
          // An object of functions held in it (`menu({ todo, actions: removal })`, `deep({ more: { actions } })`): checked the same way.
          if (depth < 4 && held.flags & TypeFlags.Object && !this.facts.callSignaturesOf(held).length && !this.facts.isList(held) && !this.facts.carried(held).length) {
            for (const value of this.propertyValues(arg, property.name).values) check(value, held, depth + 1);
          }
          continue;
        }
        const found = this.propertyValues(arg, property.name);
        if (found.values.length || found.params.length) this.feedCallbacks(target);
        const unknown = found.unknown ?? found.values.map((value) => this.callbacksIn(value).unknown).find((node) => !!node);
        if (!unknown) continue;
        // (What this very call writes into it, `setDone(box)`: followed, or refused, where the object is read.)
        if (this.isCallLike(call) && this.writesThrough(call, (call.arguments ?? []).findIndex((other) => same(other, arg)))) continue;
        this.report('error', codes.callbackUnbound, unknown,
          `Cannot see which function "${this.text(unknown)}" puts in "${property.name}": "${callee}" calls it with schema data, and what ` +
          `that function reads has to be added to the query. Pass "${property.name}" in an object literal written here, as a function ` +
          'written here or declared in this project, or a prop of this component.', { recipe: 'pass-function-written' });
      }
    };
    for (const { expression: arg, index, name } of holders) {
      const declared = this.expectedAt({ node: call, fn: target, entry: undefined }, index, name, arg);
      check(arg, declared && this.withoutNullish(this.constraintOf(declared)), 0);
    }
  }

  /**
   * A list handed to a project function that calls functions held in its items with
   * schema data (`columns={[{ cell: (row) => row.total }]}`): each is found as
   * `callbacksPassed` finds it (see `elementValues`), and a list or item the compiler
   * cannot see into is an error, or what the functions there read would not be fetched.
   */
  private bindListedCallbacks(node: CallLike, target: FnNode, input: Input): void {
    const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, input.name, input.expression);
    if (!declared) return;
    let paths = this.heldCallbackPaths(declared, 0);
    if (!paths.length) {
      // A generic function (`table<Row>(rows: Row[], columns: Column<Row>[])`): the type at this call, `Column<Todo>[]`.
      const signature = this.signatureOf(node);
      if (this.checker.isUnknownSignature(signature) || !signature.typeParameters?.length && !this.facts.declaredSignature(target).typeParameters?.length) return;
      const parameter = this.facts.parameterType(signature, input.index);
      const instantiated = input.name === undefined ? parameter : this.facts.propertyType(this.withoutNullish(parameter), input.name);
      if (!instantiated) return;
      paths = this.heldCallbackPaths(instantiated, 0);
      if (!paths.length) return;
    }
    this.feedCallbacks(target);
    for (const path of paths) {
      let values: Ast.Node[] = [input.expression];
      let unknown: Ast.Node | undefined;
      for (const segment of path) {
        const next: Ast.Node[] = [];
        for (const value of values) {
          const found = this.propertyValues(value, segment);
          next.push(...found.values);
          unknown ??= found.unknown;
        }
        values = next;
      }
      unknown ??= values.map((value) => this.callbacksIn(value).unknown).find((found) => !!found);
      if (!unknown) {
        this.spreadForeignCallbacks(node, input, values.flatMap((value) => this.callbacksIn(value).fns));
        continue;
      }
      const name = path.filter((segment) => segment !== ELEMENT).join('.');
      const list = this.text(unknown);
      // Its type is all that is known: the function may call what the items hold, or only add to the list.
      const may = `Cannot see which functions "${list}" holds: "${this.calleeText(node)}" may call the "${name}" of its items with schema data, ` +
        'and what those functions read has to be added to the query';
      // A const list that some module adds to (it may be the function it is handed to): where.
      const held = this.skipOuter(unknown);
      const declaration = held.kind === this.kind.Identifier ? this.declarationOf(held) : undefined;
      const writer = declaration?.kind === this.kind.VariableDeclaration ? this.host.listWriter(declaration as Ast.VariableDeclaration) : undefined;
      if (writer) {
        this.report('error', codes.callbackUnbound, unknown,
          `${may}, but ${this.changedAt(list, writer, true)}. Write every item where "${list}" is declared and have no module add to it or change ` +
          `its items (\`[...${list}, more]\` makes another list instead).`, { recipe: 'write-holder-out' });
        return;
      }
      this.report('error', codes.callbackUnbound, unknown,
        `${may}. Pass a list written here (or a const holding one that nothing adds to), with functions written in it or declared in this project.`,
        { recipe: 'const-written-list' });
      return;
    }
  }

  /**
   * Functions of another module held in a list handed to a project function
   * (`table(todos, todoColumns)` with `todoColumns` a registry of another module that no
   * module writes to): what each reads is spread on the data handed alongside, as for a
   * callback passed whole (see `passCallbacks`). A function written in this module reads
   * its parameter where it is written.
   */
  private spreadForeignCallbacks(node: CallLike, input: Input, fns: readonly FnNode[]): void {
    const foreign = fns.filter((fn) => fn.getSourceFile().fileName !== this.file);
    if (!foreign.length) return;
    const { inputs, receiver } = this.callInputs(node);
    const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(this.skipOuter(other.expression)));
    const sources = [receiver, ...others.map((other) => other.expression)].filter((other): other is Ast.Node => !!other && this.carriedAt(other).length > 0);
    if (!sources.length) {
      this.report('error', codes.callbackData, input.expression,
        `"${this.calleeText(node)}" may call the functions of "${this.text(input.expression)}" with data from anywhere: nothing passed to it ` +
        'alongside carries the data. Call those functions here with the data, or pass the data with them.', { recipe: 'call-where-data' });
      return;
    }
    const value = this.union(sources);
    if (!value.targets.length) {
      this.untraceable(input.expression, value.why);
      return;
    }
    for (const fn of foreign) {
      const entry = this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) this.addSpread(value.targets, slot, entry!, input.expression, undefined, true);
    }
  }

  /** The paths in a type, through lists and objects, to functions that take schema data of fixed types. */
  private heldCallbackPaths(type: Sync.Type, depth: number): string[][] {
    // The props type of every element of a component is asked about, often the same one.
    const key = `${type.id}:${depth}`;
    let paths = this.heldPaths.get(key);
    if (!paths) this.heldPaths.set(key, (paths = this.heldCallbackPathsUncached(type, depth)));
    return paths;
  }

  private heldCallbackPathsUncached(type: Sync.Type, depth: number): string[][] {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    const base = this.withoutNullish(this.constraintOf(type));
    if (depth > 3 || !(base.flags & TypeFlags.Object)) return [];
    if (this.facts.isList(base)) {
      const item = this.checker.getIndexTypeOfType(base, IndexKind.Number);
      return item ? this.heldCallbackPaths(item, depth + 1).map((path) => [ELEMENT, ...path]) : [];
    }
    if (depth === 0) return [];
    if (this.facts.callSignaturesOf(base).length) return this.fixedDataParameters(base).length ? [[]] : [];
    const properties = this.facts.mayHold(this.checker.getPropertiesOfType(base));
    return properties.flatMap((property) => {
      const held = this.facts.propertyType(base, property.name);
      return held ? this.heldCallbackPaths(held, depth + 1).map((path) => [property.name, ...path]) : [];
    });
  }

  /** A property of an object literal that a later property or spread of the same literal replaces. */
  private overridden(value: Ast.Node): boolean {
    const k = this.kind;
    const property = value.parent;
    const literal = property?.parent;
    if (!property || !literal || literal.kind !== k.ObjectLiteralExpression) return false;
    if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return false;
    const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
    if (name === undefined) return false;
    const found = this.propertyValues(literal, name);
    return !found.values.some((other) => same(other, value));
  }

  /**
   * Which functions a callee may run: the one decision every call, callback, JSX tag and
   * summary of what a function runs goes through. A function is "the one that runs" only
   * when the value it is taken from is followed to where it is made; otherwise the
   * candidates are every function of the project the value's type admits
   * (`memberImplementations`), or `unknown` names where following stopped.
   */
  protected functionsRun(callee: Ast.Node): Passed & { unknown?: Ast.Node } {
    return this.functionsCalled(callee);
  }

  /** For `callbacksIn`: a part the compiler cannot see into, the first as `unknown` and each one in `unknowns`. */
  private unseenPart(out: Passed & { unknown?: Ast.Node }, node: Ast.Node): void {
    out.unknown ??= node;
    if (!(out.unknowns ??= []).includes(node)) out.unknowns.push(node);
  }

  /**
   * The functions an expression handed over as a callback may be, the parameters of the
   * function around it that it passes on, the first part the compiler cannot tell (`unknown`), and each such part
   * (`unknowns`: `flag ? made() : madeOther()` has two).
   */
  protected callbacksIn(expression: Ast.Node, out: Passed & { unknown?: Ast.Node; writes?: Set<Ast.Node> } = { fns: [], params: [] }, depth = 0): Passed & { unknown?: Ast.Node } {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (this.isFunctionLiteral(node) || (this.isFnNode(node) && node.body)) {
      out.fns.push(node);
      return out;
    }
    if (depth < 8 && node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      this.callbacksIn(conditional.whenTrue, out, depth + 1);
      return this.callbacksIn(conditional.whenFalse, out, depth + 1);
    }
    if (depth < 8 && node.kind === k.BinaryExpression) {
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) {
        if (operator !== k.AmpersandAmpersandToken) this.callbacksIn(binary.left, out, depth + 1);
        return this.callbacksIn(binary.right, out, depth + 1);
      }
    }
    const param = this.paramPathOf(node);
    if (param) {
      out.params.push(param);
      return out;
    }
    // `handlers.onSelect`, `handlers['onSelect']`: what the object written out here holds there.
    // `cellByKey[key]`, `columns[i]`, `columns.find(...)`: each one it may pick.
    const member = depth < 8 ? this.calleeMember(node) : undefined;
    // `fns[0]`: an item of a list, any of them.
    const index = member?.name !== undefined && /^\d+$/.test(member.name) && member.receiver && this.facts.isList(this.withoutNullish(this.typeAt(member.receiver)));
    const found = member?.name !== undefined ? this.propertyValues(member.receiver, index ? ELEMENT : member.name, depth + 1) : depth < 8 ? this.pickedValues(node, depth + 1) : undefined;
    if (out.writes && member) {
      // A member copied into another object or through a spread can
      // still hold a parameter assigned on the original object.
      const names = member.name === undefined ? this.computedNames(member.nameNode) : [member.name];
      for (const name of names ?? [undefined]) {
        if (depth || member.name === undefined) this.addGetterWrites(member.receiver, name, out.writes);
        if (found?.unknown && !same(found.unknown, member.receiver)) this.addGetterWrites(found.unknown, name, out.writes);
      }
    }
    if (found) {
      // (What a Map or a ref keeps that is lost says why: see `lostKept`.)
      if (found.values.length || found.params.length || (found.unknown && this.keptLost.has(keyOf(found.unknown)))) {
        for (const value of found.values) this.callbacksIn(value, out, depth + 1);
        out.params.push(...found.params);
        if (found.unknown) this.unseenPart(out, found.unknown);
        return out;
      }
    }
    // A member of a class, interface or object type whose receiver is not followed to where it is
    // made (a factory's result, a field, a `let`, a hook's value): not the one declaration the checker
    // names, but every implementation of the project the receiver's type admits.
    if (member?.name !== undefined) {
      const implemented = this.memberImplementations(node);
      if (implemented) {
        // (Not of an object that came as `any` from a function of the project: a cast after it may name a class it is no instance of.)
        if (found?.unknown && this.hiddenByAny(found.unknown)) {
          this.unseenPart(out, found.unknown);
          return out;
        }
        out.fns.push(...implemented.fns);
        out.params.push(...implemented.params);
        if (implemented.unknown) this.unseenPart(out, implemented.unknown);
        return out;
      }
    }
    if (depth < 8 && node.kind === k.Identifier) {
      // `const [render] = useState(() => renderText)`, `const { [kind]: Widget } = widgets`: what it may hold.
      const declaration = this.declarationOf(node);
      const bound = declaration && declaration.getSourceFile().fileName === this.file ? this.boundValues(declaration, depth) : undefined;
      if (bound) {
        for (const value of bound.values) this.callbacksIn(value, out, depth + 1);
        out.params.push(...bound.params);
        if (bound.unknown) this.unseenPart(out, bound.unknown);
        return out;
      }
    }
    if (depth < 8 && node.kind === k.Identifier) {
      // `let W = TextWidget; if (done) W = DoneWidget`: what it is declared with, and every value assigned to it.
      const variable = this.declarationOf(node);
      if (variable?.kind === k.VariableDeclaration && !this.isConstName((variable as Ast.VariableDeclaration).name) &&
          (variable as Ast.VariableDeclaration).name.kind === k.Identifier && this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(node))).length) {
        const assigned = this.reassigned(variable);
        if (assigned === 'unknown' || assigned === undefined) {
          this.unseenPart(out, node);
          return out;
        }
        const initializer = (variable as Ast.VariableDeclaration).initializer;
        for (const value of initializer ? [initializer, ...assigned] : assigned) this.callbacksIn(value, out, depth + 1);
        return out;
      }
    }
    if (depth < 8 && node.kind === k.Identifier) {
      // `const onSelect = compact ? selectId : selectAll`: whichever it holds. (`const fa = A`: what `A` is, a `memo()` or
      // `forwardRef()` of a function as well as the function. `const none: typeof A | null = null`: no function.)
      const declaration = this.declarationOf(node);
      const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (initializer && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
        const inner = this.skipOuter(initializer);
        if (inner.kind === k.ConditionalExpression || inner.kind === k.BinaryExpression || inner.kind === k.ElementAccessExpression ||
            inner.kind === k.PropertyAccessExpression || inner.kind === k.CallExpression || inner.kind === k.Identifier ||
            inner.kind === k.NullKeyword) {
          return this.callbacksIn(inner, out, depth + 1);
        }
      }
    }
    // What a call returns: 8 calls deep, and on through calls of functions not already being followed (`hop1()` returning
    // `hop2()` ... returning a function: as many as the source writes, each once), each with the steps of its own. A call
    // of one already followed (`deep(n - 1)` in `deep`) stops at 8.
    // `lazy(() => import('./Details'))`, `dynamic(...)`: the component its loader loads, as a static import gives it.
    const lazy = node.kind === k.CallExpression ? this.lazyComponent(node as Ast.CallExpression) : undefined;
    if (lazy && lazy !== 'unread') {
      out.fns.push(lazy.fn);
      return out;
    }
    const hop = node.kind !== k.CallExpression || this.transparentlyWrapped(node as Ast.CallExpression) ? undefined
      : depth < CALLS_DEEP ? depth : this.newOnChain(node as Ast.CallExpression) ? 0 : undefined;
    if (hop !== undefined) {
      const returned = this.returnedFunctions(node as Ast.CallExpression, hop);
      if (returned) {
        out.fns.push(...returned.fns);
        out.params.push(...returned.params);
        if (returned.unknown) this.unseenPart(out, returned.unknown);
        return out;
      }
    }
    // Only a concrete function or a value out of sight can remain here. When
    // looking for a stored parameter neither needs a type from the checker.
    if (out.writes) return out;
    if (member?.name !== undefined && this.mayBeOtherModule(member.receiver, member.name)) {
      this.unseenPart(out, node);
      return out;
    }
    const fn = this.functionFromExpression(node);
    if (fn) {
      out.fns.push(fn);
      return out;
    }
    // `null`, `undefined`, a flag: no function. (`const cell = pick(kind)`: the call it comes from.)
    if (this.facts.callSignaturesOf(this.typeAt(node)).length) this.unseenPart(out, this.madeBy(node) ?? node);
    return out;
  }
}
