/**
 * Which functions given to a call are called with schema data and so own a fragment (`callbackAt`).
 */
import type { Callback, CallLike, FnNode, SinkContext } from '../analysis-types.ts';
import { ELEMENT, REPORTED } from '../analyze-tables.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { ParameterTypes } from './parameter-types.ts';

/** A function a call or element may call: one written in place (an arrow, a function expression) or a method of an object literal. */
export type CallbackFn = Ast.ArrowFunction | Ast.FunctionExpression | Ast.MethodDeclaration;

export abstract class CallbacksGiven extends ParameterTypes {
  private callbacks = new Map<string, Callback | null>();

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** The name of a function given to `useAction(fn)`: the action is called through `run`, so its parameters get fragments as a named function's do, from what the calls of `run` pass. It goes by the function it is written in and by `run`'s name (`<Component>_<run>`, `<Component>_action` when the tuple is kept whole), with an ordinal when another action of this module goes by the same, so the locals of different functions never collide. Only syntax goes into it (in `Actions`). */
  protected abstract actionName(fn: FnNode): string | undefined;
  /** The type a callee declares for what an input is passed as, before type arguments are inferred (in `ExpectedTypes`). */
  protected abstract expectedAt(context: SinkContext, index: number, name: string | undefined, expression: Ast.Node): Sync.Type | undefined;
  /** Whether code is inside a function with type parameters (`function uniq<T>(...)`), as the syntax says: no checker request (in `LooseValues`). */
  protected abstract inGeneric(node: Ast.Node): boolean;
  /** Expressions written as children of a JSX element: together they are its `children` prop (in `HeldValues`). */
  protected abstract jsxChildren(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): Ast.Node[];
  /** Whether a `const` list may get other elements in this module (see `listWrite`) (in `ListWrites`). */
  protected abstract mutatedList(variable: Ast.VariableDeclaration): boolean;
  /** The properties of an object literal, by name, with the expression each is given (in `ReturnedItems`). */
  protected abstract objectProperties(node: Ast.Node): Map<string, Ast.Node> | undefined;
  /** A `const` of this module made by a library call that no code hands data to (`const column = createColumnHelper<Todo>()`): every use of it is a call of one of its methods given no schema data, and what each returns goes only where nothing puts data in it either (`quietPlace`: `column.accessor('text', { cell })` in a list of columns handed to the table). Whatever its type arguments name, it holds no data of a query: the functions it is given are called with the data where what it makes meets it. Not exported, not a `let`, not handed to project code (in `ResolvedCalls`). */
  protected abstract sealedHelper(node: Ast.Node): boolean;
  /** What a spread hands on where the compiler can read it, by property, the later one winning: an object written in place (`{...{ rows: todos }}`, spreads of such objects inside), or a `const` of this module holding one that no code writes (`const props = { rows: todos }`). Undefined for anything else (a parameter, a call's result) (in `ReturnedItems`). */
  protected abstract spreadObject(expression: Ast.Node, depth?: number): Map<string, Ast.Node> | undefined;

  // ---------------------------------------------------------------------------
  // Phase 1: which functions own fragments
  // ---------------------------------------------------------------------------

  /**
   * Where a function literal handed to a call or JSX element (`todos.map(cb)`,
   * `renderItem={cb}`, a function as children) is called from. Undefined when it is
   * not handed over that way.
   */
  protected callbackSite(fn: FnNode, which?: number): {
    node: CallLike; index: number; name: string | undefined; path: readonly string[]; siblings: Ast.Node[]; receiver: Ast.Node | undefined;
    /** Passed by the name of the `const` that holds it (`todos.map(render)`). */
    named?: true;
    /** The `const` of lists or objects that holds it is passed this many times (`which` picks one; see `callbackOfUncached`). */
    uses?: number;
  } | undefined {
    const k = this.kind;
    let node: Ast.Node = fn;
    let parent = node.parent;
    // `cond ? (a) => ... : (b) => ...`, `props.onSelect ?? ((todo) => ...)`: either may be the one passed.
    const passesOn = (outer: Ast.Node, inner: Ast.Node): boolean => {
      if (outer.kind === k.ParenthesizedExpression || outer.kind === k.AsExpression || outer.kind === k.SatisfiesExpression) return true;
      if (outer.kind === k.ConditionalExpression) return !same((outer as Ast.ConditionalExpression).condition, inner);
      if (outer.kind !== k.BinaryExpression) return false;
      const binary = outer as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if (operator === k.AmpersandAmpersandToken) return same(binary.right, inner);
      return operator === k.QuestionQuestionToken || operator === k.BarBarToken;
    };
    while (parent && passesOn(parent, node)) {
      node = parent;
      parent = node.parent;
    }
    if (!parent) return undefined;
    // Held in objects and lists on the way (`columns={[{ cell: (row) => ... }]}`, or a
    // `const` of them passed once): the path to it from what is passed.
    const path: string[] = [];
    let own: Ast.Node[] = [];
    let named = false;
    let uses: number | undefined;
    // A method of an object literal (`{ get(t) { ... } }`) is where `{ get: (t) => ... }` holds its function.
    if (this.objectMethod(fn)) {
      const name = this.nameOfProperty(fn.name);
      if (name === undefined) return undefined;
      own = [...(this.objectProperties(parent) ?? [])].filter(([other]) => other !== name).map(([, value]) => value);
      path.push(name);
      node = parent;
      parent = node.parent;
      if (!parent) return undefined;
    }
    for (let depth = 0; depth < 8; depth++) {
      if (parent.kind === k.PropertyAssignment && parent.parent?.kind === k.ObjectLiteralExpression &&
          same((parent as Ast.PropertyAssignment).initializer, node)) {
        const literal = parent.parent as Ast.ObjectLiteralExpression;
        const name = this.nameOfProperty((parent as Ast.PropertyAssignment).name);
        if (name === undefined) return undefined;
        if (!path.length) own = [...(this.objectProperties(literal) ?? [])].filter(([other]) => other !== name).map(([, value]) => value);
        path.unshift(name);
        node = literal;
      } else if (parent.kind === k.ArrayLiteralExpression && (path.length || (!!parent.parent && (this.isCallLike(parent.parent) ||
        (parent.parent.kind === k.PropertyAssignment && same((parent.parent as Ast.PropertyAssignment).initializer, parent)))))) {
        // (Or an element of a list handed to a call itself: remeda's `sortBy(todos, [(todo) => todo.text, 'desc'])`; or of a
        // list in an object handed to it: match-sorter's `{ keys: ['text', (todo) => todo.author.name] }`.)
        path.unshift(ELEMENT);
        node = parent;
      } else if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node)) {
        const passed = this.passedUses(parent as Ast.VariableDeclaration);
        // A function held by its own `const` and passed several times owns a fragment, as a named function does.
        if (!passed || (passed.length > 1 && (!path.length || uses !== undefined))) return undefined;
        if (passed.length > 1) uses = passed.length;
        named ||= !path.length;
        node = passed[passed.length > 1 ? which ?? 0 : 0]!;
        if (!node) return undefined;
      } else if (path.length && (parent.kind === k.ParenthesizedExpression || parent.kind === k.AsExpression || parent.kind === k.SatisfiesExpression)) {
        node = parent;
      } else {
        break;
      }
      parent = node.parent;
      if (!parent) return undefined;
    }
    const fromCall = (call: CallLike, argument: Ast.Node) => {
      if (!this.isCallLike(call)) return undefined;
      const args = call.arguments ?? [];
      const index = args.findIndex((arg) => same(arg, argument));
      if (index < 0) return undefined;
      const callee = this.skipOuter(call.expression);
      const receiver =
        callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression
          ? (callee as Ast.PropertyAccessExpression).expression
          : undefined;
      const siblings = [...own, ...args.filter((arg) => !same(arg, argument) && arg.kind !== k.SpreadElement)];
      return { node: call, index, name: path[0], path, siblings, receiver, ...(named ? { named: true as const } : {}), ...(uses ? { uses } : {}) };
    };
    if (this.isCallLike(parent)) return fromCall(parent, node);
    if (parent.kind !== k.JsxExpression) return undefined;
    const holder = parent.parent;
    let element: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement;
    let name: string;
    if (holder?.kind === k.JsxAttribute) {
      const attribute = holder as Ast.JsxAttribute;
      if (attribute.name.kind !== k.Identifier) return undefined;
      name = (attribute.name as Ast.Identifier).text;
      element = attribute.parent.parent as Ast.JsxSelfClosingElement | Ast.JsxOpeningElement;
    } else if (holder?.kind === k.JsxElement && !path.length) {
      name = 'children';
      element = (holder as Ast.JsxElement).openingElement;
    } else {
      return undefined;
    }
    // The other props as the element ends up with them, a later attribute or spread winning: what a spread passes where its
    // object can be read (`{...props}` of `const props = { rows: todos }`) is as if written as attributes.
    const props = new Map<string, Ast.Node>();
    const attributes = this.jsxAttributes(element);
    for (const attribute of element.attributes.properties) {
      if (attribute.kind === k.JsxSpreadAttribute) {
        for (const [other, value] of this.spreadObject((attribute as Ast.JsxSpreadAttribute).expression) ?? []) props.set(other, value);
        continue;
      }
      const written = attribute.kind === k.JsxAttribute && (attribute as Ast.JsxAttribute).name.kind === k.Identifier ? ((attribute as Ast.JsxAttribute).name as Ast.Identifier).text : undefined;
      const value = written === undefined ? undefined : attributes.get(written);
      if (written !== undefined && value) props.set(written, value);
    }
    const siblings = [...own, ...[...props].filter(([other]) => other !== name).map(([, value]) => value)];
    if (name !== 'children') siblings.push(...this.jsxChildren(element));
    return { node: element, index: 0, name, path: [name, ...path], siblings, receiver: undefined, ...(named ? { named: true as const } : {}), ...(uses ? { uses } : {}) };
  }

  /**
   * Where a `const` is passed, when that is its one use besides its declaration: as an
   * argument or a JSX attribute, directly. Undefined otherwise, or when it is changed.
   */
  private onlyUse(variable: Ast.VariableDeclaration): Ast.Node | undefined {
    const uses = this.passedUses(variable);
    return uses?.length === 1 ? uses[0] : undefined;
  }

  /**
   * Where a `const` is passed, when every use of it besides its declaration is passed as
   * an argument or a JSX attribute, directly. Undefined otherwise, or when it is changed.
   */
  private passedUses(variable: Ast.VariableDeclaration): Ast.Node[] | undefined {
    const k = this.kind;
    if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || this.mutatedList(variable)) return undefined;
    const symbol = this.symbolAt(variable.name);
    if (!symbol) return undefined;
    const uses = this.referencesTo(symbol)
      .map((handle) => handle.resolve())
      .filter((reference) => !reference || !same(reference, variable.name));
    if (!uses.length) return undefined;
    const out: Ast.Node[] = [];
    for (const reference of uses) {
      if (!reference) return undefined;
      let use: Ast.Node = reference;
      while (use.parent && (use.parent.kind === k.ParenthesizedExpression || use.parent.kind === k.AsExpression || use.parent.kind === k.SatisfiesExpression)) use = use.parent;
      const parent = use.parent;
      if (parent && this.isCallLike(parent) && (parent.arguments ?? []).some((arg) => same(arg, use))) out.push(use);
      else if (parent?.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) out.push(use);
      else return undefined;
    }
    return out;
  }

  /**
   * The rows a package's element is given (`value={rows}`) when `fn` is a prop of that element or of an element among its
   * children (`<Column body={...} />` in `<DataTable value={rows}>`), and the app types its one parameter that may take
   * schema data as a row: a row fits the type (`(issue: Issue) => ...`), or one of its members (`(e: { data: Issue }) =>
   * e.data.title`). The library is taken to call it with a row, as the app says. Undefined for a parameter left untyped,
   * typed so no row fits, or typed by nothing of the schema (`unknown`, `object`).
   */
  protected annotatedRowsOf(fn: CallbackFn, site: { node: CallLike; path: readonly string[] }): Ast.Node | undefined {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    if (site.path.length !== 1 || (site.node.kind !== k.JsxOpeningElement && site.node.kind !== k.JsxSelfClosingElement)) return undefined;
    const schema = (parameter: Ast.ParameterDeclaration) => this.carriedAt(parameter).length > 0 || this.heldTypenames(this.typeAt(parameter)).length > 0;
    const taking = fn.parameters.filter(schema);
    if (taking.length !== 1 || !taking[0]!.type) return undefined;
    const annotated = this.withoutNullish(this.typeAt(taking[0]!));
    const fits = (item: Sync.Type) => this.checker.isTypeAssignableTo(item, annotated) ||
      this.checker.getPropertiesOfType(annotated).some((property) => {
        const member = this.facts.propertyType(annotated, property.name);
        return !!member && !(member.flags & (TypeFlags.Any | TypeFlags.Unknown)) && this.facts.direct(this.withoutNullish(member)).length > 0 &&
          this.checker.isTypeAssignableTo(item, this.withoutNullish(member));
      });
    let opening: Ast.Node | undefined = site.node;
    for (let depth = 0; depth < 3 && opening; depth++) {
      if (this.isExternalCallLike(opening as CallLike)) {
        for (const attribute of (opening as Ast.JsxOpeningLikeElement).attributes.properties) {
          const value = attribute.kind === k.JsxAttribute ? (attribute as Ast.JsxAttribute).initializer : undefined;
          const expression = value?.kind === k.JsxExpression ? (value as Ast.JsxExpression).expression : undefined;
          if (!expression || (expression.pos <= fn.pos && fn.end <= expression.end) || !this.carriedAt(expression).length) continue;
          const type = this.withoutNullish(this.typeAt(expression));
          const item = this.facts.isList(type) ? this.listItemTypes(type)[0] : undefined;
          if (item && fits(this.withoutNullish(item))) return expression;
        }
      }
      // The element whose children it is among, through JSX alone.
      const element: Ast.Node | undefined = opening.kind === k.JsxOpeningElement ? opening.parent : opening;
      opening = element?.parent?.kind === k.JsxElement ? (element.parent as Ast.JsxElement).openingElement : undefined;
    }
    return undefined;
  }

  /** A function as written with `parameter` typed `type` (`(row: Todo) => row.text`), or its head alone when it is long. */
  protected typedParameter(fn: Ast.ArrowFunction | Ast.FunctionExpression, parameter: Ast.ParameterDeclaration, type: string): string {
    const start = fn.getStart(this.sourceFile);
    const source = this.text(fn);
    const name = this.text(parameter.name);
    const from = parameter.name.getStart(this.sourceFile) - start;
    const to = parameter.name.end - start;
    const bare = fn.kind === this.kind.ArrowFunction && !source.slice(0, from).includes('(');
    const whole = bare ? `${source.slice(0, from)}(${name}: ${type})${source.slice(to)}` : `${source.slice(0, to)}: ${type}${source.slice(to)}`;
    return whole.length <= 80 && !whole.includes('\n') ? whole : `(${name}: ${type}) => ...`;
  }

  /** A call or JSX element whose callee is declared outside the project, or cannot be told. */
  protected isExternalCallLike(node: CallLike): boolean {
    const declaration = this.signatureOf(node).declaration;
    // The generated schema module only hands out what the runtime received.
    return !declaration || isExternalPath(declaration.path) || declaration.path === this.host.generatedPath;
  }

  /**
   * For a function literal handed to a call, where its parameters get their schema
   * data. A callee declared outside the project cannot make up schema data, so it can
   * only pass what it was given: the receiver (`todos` in `todos.map(cb)`) and, for
   * parameters it must be inferring, the other inputs. A project function can get data
   * from anywhere, unless its declared signature makes the callback's parameter a type
   * parameter (`<T>(items: T[], render: (item: T) => ...)`): then the data must come
   * from what is passed alongside the callback. Undefined when the function is not such
   * a callback or gets no schema data.
   */
  protected callbackOf(fn: FnNode): Callback | undefined {
    if (!this.isFunctionLiteral(fn) && !this.objectMethod(fn)) return undefined;
    const key = keyOf(fn);
    const known = this.callbacks.get(key);
    if (known !== undefined) return known ?? undefined;
    const callback = this.callbackOfUncached(fn);
    this.callbacks.set(key, callback ?? null);
    return callback;
  }

  /** A method of an object literal, with a body: handed on with its object as a function in a property is. */
  private objectMethod(fn: Ast.Node): fn is Ast.MethodDeclaration {
    return fn.kind === this.kind.MethodDeclaration && fn.parent?.kind === this.kind.ObjectLiteralExpression && !!(fn as Ast.MethodDeclaration).body;
  }

  private callbackOfUncached(fn: CallbackFn): Callback | undefined {
    // The functions of `startPages()` get their data from its operation (see `resolveParameter`).
    if (this.pagesOf(fn) || this.watchOf(fn) || this.refetchFromOf(fn)) return undefined;
    // `const [run] = useAction(fn)`: `fn` is called through `run`, as a named function is.
    if (this.actionName(fn)) return undefined;
    const found = this.callbackSite(fn);
    if (!found) return undefined;
    // A list or object of functions passed several times (`renderTable(todos, columns)` twice): its functions are called
    // at each with what is passed alongside there, so they read the data of every one.
    if (found.uses) {
      // (A call that gives it no schema data, `decide(result, ...)` of an object of plain helpers, says nothing, as for one use.)
      const each: Callback[] = [];
      for (let which = 0; which < found.uses; which++) {
        const site = which ? this.callbackSite(fn, which) : found;
        const callback = site && this.callbackAt(fn, site);
        if (callback) each.push(callback);
      }
      if (!each.length) return undefined;
      if (each.every((callback) => callback?.sources?.length)) {
        const sources: Ast.Node[] = [];
        for (const callback of each) for (const source of callback!.sources!) if (!sources.some((other) => same(other, source))) sources.push(source);
        return { sources };
      }
      // Each call calls it itself (a project function taking the list): it owns a fragment, spread where each calls it.
      if (each.every((callback) => callback?.bound)) return each[0];
      const why = each.find((callback) => callback?.why)?.why;
      return { why: why ?? `the list or object that holds it is passed to several calls, and not every one of them passes the data it is called with alongside it. Pass it where the data is passed with it at each call` };
    }
    const callback = this.callbackAt(fn, found);
    // A function passed by the name of its `const` (`edges.map(render)`) is followed like
    // one written there only when its data comes from what is passed alongside; otherwise
    // it owns a fragment, as a named function does.
    return found.named && !callback?.sources ? undefined : callback;
  }

  private callbackAt(fn: CallbackFn, found: NonNullable<ReturnType<ModuleAnalysis['callbackSite']>>): Callback | undefined {
    this.prefetchTypes([...found.siblings, ...fn.parameters]);
    // Handed to a member the project adds to a library type (`todos.mine((todo) => ...)`): what it calls it with is not seen.
    const added = found.node.kind === this.kind.CallExpression ? this.skipOuter((found.node as Ast.CallExpression).expression) : undefined;
    if (added?.kind === this.kind.PropertyAccessExpression && this.reportAddedMember(added as Ast.PropertyAccessExpression)) return { why: REPORTED };
    // A function passed alongside (`make={() => todo}`) passes on what it returns.
    const siblings = this.returnSources(found.siblings);
    const site = { ...found, siblings: typeof siblings === 'string' ? [] : siblings };
    const inputs = [...(site.receiver ? [site.receiver] : []), ...site.siblings];
    this.prefetchTypes(inputs);
    const carrying = (node: Ast.Node) => this.carriedAt(node).length > 0;
    const unseen = () => (typeof siblings === 'string' && fn.parameters.some((parameter) => carrying(parameter)) ? { why: siblings } : undefined);

    // A project component wrapped by a library (`memo(function Row() { ... })`) is that component.
    if (this.isExternalCallLike(site.node) && !this.calleeFunction(site.node)) {
      // A list of objects around the data (`Object.values({ a: { todo } })`) hands its items' data on too.
      const holding = (node: Ast.Node) => carrying(node) || this.heldTypenames(this.typeAt(node)).length > 0;
      // (An array method of a list of objects the code makes, `page`, hands its items on itself: see `resolveParameter`.)
      // In a generic function, a list it is given (`a.map((item) => ...)` of `a: readonly A[]`) holds whatever the caller passes.
      const given = (node: Ast.Node) => this.isArrayCallback(fn) && this.inGeneric(node) && this.mentionsTypeParameter(this.typeAt(node), 0) && !!this.resolve(node).param;
      // (A helper no code hands data to, `column.display({ cell })`, calls nothing with data: see `sealedHelper`.)
      const sources = site.receiver && !this.sealedHelper(site.receiver) && (carrying(site.receiver) || (holding(site.receiver) && !(this.isArrayCallback(fn) && this.resolve(site.receiver).page)) || given(site.receiver))
        ? [site.receiver]
        : [];
      // A parameter the library types as what it is given (`(item: T) => K` with `items: Iterable<T>`) gets that, typed
      // where it is written too (`Object.groupBy(todos, (todo: Todo) => ...)`; was: no source, and what it read not fetched).
      const declared = () => {
        if (site.name !== undefined || site.path.length) return false;
        const callable = this.expectedAt({ node: site.node, fn: undefined, entry: undefined }, site.index, undefined, fn);
        return !!callable && this.facts.callSignaturesOf(this.withoutNullish(callable)).some((signature) =>
          fn.parameters.every((parameter, index) => !parameter.type || this.isGenericData(this.facts.parameterType(signature, index))));
      };
      if (fn.parameters.some((parameter) => !parameter.type) || (fn.parameters.length && declared())) {
        const why = unseen();
        if (why) return why;
        sources.push(...site.siblings.filter(holding));
      }
      // A prop of a package's element, or of one of its children, whose parameter the app types as a row of what the
      // element is given (`<Column body={(issue: Issue) => ...} />` in `<DataTable value={rows}>`): called with a row.
      const rows = sources.length ? undefined : this.annotatedRowsOf(fn, site);
      if (rows) sources.push(rows);
      return sources.length ? { sources } : undefined;
    }

    // Parameters that get schema data, as a whole or as properties of an object.
    // (A parameter typed by the fields it reads, given schema data there, receives it: see `parameterDataType`.)
    const receiving = fn.parameters
      .map((parameter, index) => {
        const type = this.parameterDataType(fn, parameter);
        return { parameter, index, slots: this.facts.carried(type).length ? undefined : this.recordSlots(type) };
      })
      .filter(({ slots }) => !slots || slots.length);
    if (!receiving.length) return undefined;

    const target = this.calleeFunction(site.node);
    const declared = this.expectedAtPath({ node: site.node, fn: target, entry: undefined }, site.index, site.path, fn);
    const callable = declared && this.constraintOf(this.withoutNullish(declared));
    if (!callable || callable.flags & this.host.backend.sync.TypeFlags.TypeParameter) return undefined;
    const signatures = this.facts.callSignaturesOf(callable);
    if (!signatures.length) return undefined;

    const callee = this.calleeText(site.node);
    let fixedCount = 0;
    let first: { parameter: Ast.ParameterDeclaration; fixed: string | true; expected: Sync.Type } | undefined;
    for (const { parameter, index, slots } of receiving) {
      for (const signature of signatures) {
        const expected = this.facts.parameterType(signature, index);
        const names = slots?.map((slot) => slot.name);
        const fixed = names
          ? !this.isGenericData(expected) && names.find((name) => {
              const property = this.facts.propertyType(this.withoutNullish(expected), name);
              return !property || !this.isGenericData(property);
            })
          : !this.isGenericData(expected);
        if (!fixed) continue;
        fixedCount++;
        first ??= { parameter, fixed, expected };
        break;
      }
    }
    if (first) {
      // A project function that calls it with data of fixed types: what it reads is
      // spread where that function calls it (see `spreadBinders`). When only some of its
      // parameters are, the others would get data from what is passed alongside, which
      // that function does not hand to it.
      if (target && fixedCount === receiving.length) {
        return { bound: { callee: target, node: site.node, index: site.index, path: site.path } };
      }
      const { parameter, fixed, expected } = first;
      const what = typeof fixed === 'string' ? `"${fixed}" of "${this.text(parameter.name)}"` : `"${this.text(parameter.name)}"`;
      return {
        why: target
          ? `"${callee}" declares ${what} as ${this.checker.typeToString(expected)}, and the other parameters of this function as type parameters, ` +
            `which it can only fill with data given to it here. Declare all of them with their types, or all of them generic`
          : `"${callee}" declares ${what} as ${this.checker.typeToString(expected)}, and its code is out of sight, so it may call this function ` +
            `with such data from anywhere. Call a function of this project whose code the compiler can see, declare only the fields this ` +
            `function reads (${this.pickHint(this.facts.direct(this.withoutNullish(expected))[0])}, with each field it reads in place of <field>: ` +
            `those are selected where "${callee}" calls it), ` +
            `or make "${callee}" generic in it (<T>(items: T[], render: (item: T) => ...)) so it can only pass on data given to it here`,
      };
    }
    const why = unseen();
    if (why) return why;
    const sources = inputs.filter(carrying);
    if (!sources.length) {
      // `new Table<Todo>([{ cell: (todo) => todo.text }])`, `table.render(todos)`: functions kept in an instance to call later.
      if (site.node.kind === this.kind.NewExpression && !isExternalPath(this.signatureOf(site.node).declaration?.path ?? '/node_modules/')) {
        return {
          why: `"${callee}" keeps the functions its constructor is given and calls them later, with data the compiler does not follow from that ` +
            `call back to this one. Hand the data and the functions to the same call: a method that takes both ` +
            `(\`render(rows: readonly Row[], columns: Column<Row>[])\`), or a function (\`renderTable(todos, columns)\`)`,
        };
      }
      // `compose(f, g)` handed on, `todos.map(compose(...))`: given only functions, it returns one made of them, and that one
      // gets the data where it is called, which the compiler does not follow back to these functions. No data can be passed
      // to the same call: the fix is the made function written out where it is called.
      const composed = this.composedCall(site.node);
      if (composed) {
        return {
          why: `"${callee}" is given only functions and returns one made of them, which gets the data where it is called` +
            `${composed.at ? ` (${composed.at})` : ''}, and the compiler does not follow that back to the functions given to "${callee}". ` +
            'Write the function it makes as a function of this project that reads the fields itself, and pass that by its name ' +
            `${composed.at ? `(\`${composed.at.replace(/\(\.\.\.\)$/, '')}(format)\`, with \`function format(...) { ... }\`)` : ''}, or read the fields ` +
            'in a function written where the data is',
        };
      }
      return {
        why:
          `nothing passed to "${callee}" alongside this function carries that data. Pass the data to the same call`,
      };
    }
    return { sources };
  }

  /**
   * A call given only functions that returns a function (`compose(f, g)`, lodash's `flow`), with where what it returns is
   * handed on (`todos.map(...)`), for `callbackSources`' message.
   */
  private composedCall(node: Ast.Node): { at: string | undefined } | undefined {
    const k = this.kind;
    if (node.kind !== k.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    if (!call.arguments.length || call.arguments.some((argument) => argument.kind === k.SpreadElement ||
      !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(argument))).length)) return undefined;
    if (!this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(call))).length) return undefined;
    let outer: Ast.Node = call;
    while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
    const parent = outer.parent;
    const at = parent?.kind === k.CallExpression && (parent as Ast.CallExpression).arguments.some((argument) => same(argument, outer))
      ? `${this.shortText((parent as Ast.CallExpression).expression)}(...)` : undefined;
    return { at };
  }
}
