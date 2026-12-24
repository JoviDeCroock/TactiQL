/**
 * Layer 15 of the chain listed at the top of analyze.ts, the section "Phase 1: which
 * functions own fragments" of a module's analysis: which functions own fragments: the
 * callbacks, props and parameters schema data is handed to, why a read is guarded or passed,
 * and the slot a fragment fills. What it calls further up the chain is declared as abstract
 * members in the layers below, or here when no other layer calls it.
 */
import type { Entry, GuardContext, Slot } from './analysis-results.ts';
import type { BoundSite, Callback, CallLike, FnNode, ParamPath, SinkContext, Target } from './analysis-types.ts';
import { within } from './analyze-functions.ts';
import { ELEMENT, EMPTY, REPORTED } from './analyze-tables.ts';
import type { ModuleAnalysis } from './analyze.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { isExternalPath, isPackagePath } from './builtins.ts';
import { tactiqlPackageOf } from '../shared/own-packages.ts';
import { writtenGeneric } from './written-generic.ts';
import { DEFINE_PAGES, DEFINE_QUERY } from '../schema/codegen.ts';
import { codes } from '../diagnostics/diagnostics.ts';
import { createSelectionSet, type FragmentIR, type OperationIR, type RootIR } from '../ir.ts';
import { graphqlName } from '../project/module-names.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import { Provenance } from './provenance.ts';

/** Types made of another, which a parameter written with one of a type of the project is typed by too (`Pick<Item, 'text'>`). */
const UTILITY_TYPES = new Set(['Pick', 'Omit', 'Partial', 'Required', 'Readonly', 'NonNullable', 'Parameters']);
/** A function a call or element may call: one written in place (an arrow, a function expression) or a method of an object literal. */
type CallbackFn = Ast.ArrowFunction | Ast.FunctionExpression | Ast.MethodDeclaration;

export abstract class FragmentOwners extends Provenance {
  private entries = new Map<string, Entry | null>();
  protected functions: FnNode[] = [];
  private callbacks = new Map<string, Callback | null>();
  private dataTypes = new Map<string, Sync.Type>();
  private handed: Map<string, Ast.Identifier[]> | undefined;
  private ownTypes: Set<string> | undefined;
  private retyped: Set<string> | undefined;
  private boundNames: Map<string, string> | undefined;
  private propertyOrdinals: Map<string, string> | undefined;
  private nestedOrdinals: Map<string, string> | undefined;

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** The name of a function given to `useAction(fn)`: the action is called through `run`, so its parameters get fragments as a named function's do, from what the calls of `run` pass. It goes by the function it is written in and by `run`'s name (`<Component>_<run>`, `<Component>_action` when the tuple is kept whole), with an ordinal when another action of this module goes by the same, so the locals of different functions never collide. Only syntax goes into it (in `FragmentSpreads`). */
  protected abstract actionName(fn: FnNode): string | undefined;
  /** A type parameter's base constraint; any other type as it is (in `Callbacks`). */
  protected abstract constraintOf(type: Sync.Type): Sync.Type;
  /** The type a callee declares for what an input is passed as, before type arguments are inferred (in `Callbacks`). */
  protected abstract expectedAt(context: SinkContext, index: number, name: string | undefined, expression: Ast.Node): Sync.Type | undefined;
  /** `expectedAt` for a path into the argument: property names, and `ELEMENT` for the items of a list (in `Callbacks`). */
  protected abstract expectedAtPath(context: SinkContext, index: number, path: readonly string[], expression: Ast.Node): Sync.Type | undefined;
  /** Whether code is inside a function with type parameters (`function uniq<T>(...)`), as the syntax says: no checker request (in `Resolution`). */
  protected abstract inGeneric(node: Ast.Node): boolean;
  /** Expressions written as children of a JSX element: together they are its `children` prop (in `FragmentSpreads`). */
  protected abstract jsxChildren(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): Ast.Node[];
  /** Whether a type is or holds a type parameter, through unions, type arguments and plain object types (4 levels) (in `Resolution`). */
  protected abstract mentionsTypeParameter(type: Sync.Type, depth: number): boolean;
  /** Whether a `const` list may get other elements in this module (see `listWrite`) (in `FragmentSpreads`). */
  protected abstract mutatedList(variable: Ast.VariableDeclaration): boolean;
  /** The properties of an object literal, by name, with the expression each is given (in `FragmentSpreads`). */
  protected abstract objectProperties(node: Ast.Node): Map<string, Ast.Node> | undefined;
  /** The schema object type whose fields some of these properties are, declared in the generated module (a `Pick<>` or `Omit<>` keeps the field's declaration), when they are all one type's; the others are the app's own (`extra`) (in `ContextData`). */
  protected abstract projectedFrom(properties: readonly Sync.Symbol[]): string | undefined;
  /** A `const` of this module made by a library call that no code hands data to (`const column = createColumnHelper<Todo>()`): every use of it is a call of one of its methods given no schema data, and what each returns goes only where nothing puts data in it either (`quietPlace`: `column.accessor('text', { cell })` in a list of columns handed to the table). Whatever its type arguments name, it holds no data of a query: the functions it is given are called with the data where what it makes meets it. Not exported, not a `let`, not handed to project code (in `Resolution`). */
  protected abstract sealedHelper(node: Ast.Node): boolean;
  /** What a spread hands on where the compiler can read it, by property, the later one winning: an object written in place (`{...{ rows: todos }}`, spreads of such objects inside), or a `const` of this module holding one that no code writes (`const props = { rows: todos }`). Undefined for anything else (a parameter, a call's result) (in `FragmentSpreads`). */
  protected abstract spreadObject(expression: Ast.Node, depth?: number): Map<string, Ast.Node> | undefined;
  /** Whether values of an object type, an intersection with one (`Pick<Todo, 'text' | 'author'> & { extra?: number }`), or of one member of a union, may hold schema data in their properties (in `ReturnSummaries`). */
  protected abstract typeHolds(type: Sync.Type): boolean;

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

  /**
   * What values handed to a call can pass on: each value itself, and for a function,
   * what it returns (`pick(fallback, () => todo)`), also when it is held in an object or
   * array literal (`wrap({ make: () => todo })`). Why not, when a function whose code is
   * out of sight may return schema data.
   */
  protected returnSources(nodes: readonly Ast.Node[], depth = 0): Ast.Node[] | string {
    const k = this.kind;
    const out: Ast.Node[] = [];
    for (const node of nodes) {
      const inner = this.skipOuter(node);
      if (inner.kind === k.ObjectLiteralExpression || inner.kind === k.ArrayLiteralExpression || inner.kind === k.SpreadElement) {
        out.push(node);
        if (depth >= 4) continue;
        // The functions it holds, and the object and array literals that may hold more.
        const held = this.heldFunctions(inner);
        this.prefetchTypes(held);
        const functions = held.filter((value) => {
          const expression = this.skipOuter(value);
          return expression.kind === k.ObjectLiteralExpression || expression.kind === k.ArrayLiteralExpression ||
            this.isFnNode(expression) || this.facts.callSignaturesOf(this.typeAt(value)).length > 0;
        });
        const nested = this.returnSources(functions, depth + 1);
        if (typeof nested === 'string') return nested;
        // What the literals themselves hold is already reached through `node`.
        out.push(...nested.filter((source) => !functions.includes(source)));
        continue;
      }
      if (inner.kind === k.MethodDeclaration) {
        out.push(...this.returnsOf(inner as Ast.MethodDeclaration));
        continue;
      }
      const literal = this.isFunctionLiteral(inner);
      const signatures = literal || this.isFieldValue(node) ? [] : this.facts.callSignaturesOf(this.typeAt(node));
      if (!literal && !signatures.length) {
        out.push(node);
        continue;
      }
      const fn = literal ? inner : this.functionFromExpression(node);
      if (fn && fn.getSourceFile().fileName === this.file) {
        out.push(...this.returnsOf(fn));
        continue;
      }
      const returns = signatures.map((signature) => this.checker.getReturnTypeOfSignature(signature));
      if (returns.some((type) => this.facts.carried(type).length || this.typeHolds(type))) {
        return `"${this.text(node)}" is a function whose code the compiler cannot see, and what it returns is passed on here. ` +
          'Pass a function written inline, or one declared in this module';
      }
    }
    return out;
  }

  /**
   * A field whose arguments are all optional, read as a plain property (`query.todos`):
   * its type is the data and a function of the arguments (codegen's `$Field`), and as a
   * value it is the data. Passed on, it is not a function whose code is out of sight.
   */
  private isFieldValue(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(node);
    if (!(type.flags & TypeFlags.Intersection)) return false;
    return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => !this.facts.callSignaturesOf(member).length && this.facts.carried(member).length > 0);
  }

  /** The values an object or array literal holds directly: elements, property values, methods. */
  private heldFunctions(literal: Ast.Node): Ast.Node[] {
    const k = this.kind;
    if (literal.kind === k.ArrayLiteralExpression) return [...(literal as Ast.ArrayLiteralExpression).elements];
    if (literal.kind === k.SpreadElement) return [(literal as Ast.SpreadElement).expression];
    return (literal as Ast.ObjectLiteralExpression).properties.flatMap((property): Ast.Node[] => {
      switch (property.kind) {
        case k.PropertyAssignment:
          return [(property as Ast.PropertyAssignment).initializer];
        case k.ShorthandPropertyAssignment:
          return [(property as Ast.ShorthandPropertyAssignment).name];
        case k.SpreadAssignment:
          return [(property as Ast.SpreadAssignment).expression];
        case k.MethodDeclaration:
          return [property];
        default:
          return [];
      }
    });
  }

  /** A declared type that can only hold data handed in as a type argument: `T`, `T[]`, `T | null`. */
  protected isGenericData(type: Sync.Type, own?: ReadonlySet<number>): boolean {
    const { TypeFlags } = this.host.backend.sync;
    // With `own`, only the signature's own type parameters: one of a generic interface or
    // class (`get(): Row` of `Getter<Row>`) is what the object was made with, not what the call is given.
    if (type.flags & TypeFlags.TypeParameter) return !own || own.has(type.id);
    if (type.flags & TypeFlags.Union) {
      const members = (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
      return members.length > 0 && members.every((member) => this.isGenericData(member, own));
    }
    if (this.facts.isList(type)) {
      return this.listItemTypes(type).every((argument) => this.isGenericData(argument, own));
    }
    if (type.flags & TypeFlags.Conditional) {
      // `Awaited<T>`: what awaiting data handed in gives, as an async function returns it.
      const alias = type.getAliasSymbol();
      const [argument] = type.getAliasTypeArguments() ?? [];
      return alias?.name === 'Awaited' && alias.declarations.every((declaration) => isExternalPath(declaration.path)) &&
        !!argument && this.isGenericData(argument, own);
    }
    return false;
  }

  /** Whether a parameter is declared as one of its function's type parameters (`<T>(t: T)`), read from the syntax alone. */
  protected typeParameterOf(fn: FnNode, parameter: Ast.ParameterDeclaration): boolean {
    const k = this.kind;
    const type = parameter.type;
    if (parameter.dotDotDotToken || !type || type.kind !== k.TypeReference) return false;
    const name = (type as Ast.TypeReferenceNode).typeName;
    if (name.kind !== k.Identifier || (type as Ast.TypeReferenceNode).typeArguments?.length) return false;
    return !!fn.typeParameters?.some((declared) => declared.name.text === (name as Ast.Identifier).text);
  }

  protected calleeText(node: CallLike): string {
    return this.text(this.isCallLike(node) ? node.expression : node.tagName);
  }

  /** Properties of a plain props object type that hold schema data. */
  protected recordSlots(type: Sync.Type, prefetchIndexes = false): { name: string; carried: readonly string[] }[] {
    const { TypeFlags } = this.host.backend.sync;
    // (An object type is its own non-nullable type.)
    const base = type.flags === TypeFlags.Object ? type : this.checker.getNonNullableType(type);
    if (base.flags & TypeFlags.Union) return this.unionRecordSlots(base as Sync.UnionType, prefetchIndexes);
    if (!(base.flags & (TypeFlags.Object | TypeFlags.Intersection))) return [];
    if (this.facts.isList(base) || this.facts.isDefinition(base) || this.facts.isApi(base)) return [];
    // Props types come from the project; skip the long tail of library types. A mapped type
    // of a library over the project's (`Readonly<Props>`, the props of a class component) is
    // declared in the library and has the project's properties: those are looked at.
    const symbol = base.getSymbol();
    const mapped = base.flags & TypeFlags.Object && (base as Sync.ObjectType).objectFlags & this.host.backend.sync.ObjectFlags.Mapped;
    if (!mapped && symbol && symbol.declarations.some((declaration) => isPackagePath(declaration.path))) return [];
    // typeHolds checks index signatures next if no named property carries data.
    const properties = this.facts.mayHold(prefetchIndexes ? this.facts.recordMembers(base)[0] : this.checker.getPropertiesOfType(base));
    if (!properties.length) return [];
    const types = this.facts.typesOfSymbols(properties);
    const slots: { name: string; carried: readonly string[] }[] = [];
    properties.forEach((property, index) => {
      const carried = this.facts.carried(types[index]!);
      if (carried.length) slots.push({ name: property.name, carried });
    });
    return slots;
  }

  /**
   * Properties of a union of props object types (`{ todo: Todo; kind: 'a' } | { todo: Todo; kind: 'b' }`, also
   * `{ todo: Todo } & (A | B)`, which is one) that hold schema data in the members that have them: one slot each, as for a
   * plain props object, of the schema types of all those members. A member without the property, or with it only null or
   * undefined (`todo?: undefined`), gives it nothing: what is read of it is read of the members that have it. A property
   * that in some member may be data of no schema type (any, unknown, `object`, a type of the project's own, a type
   * parameter) gets no slot: a read of it there would not be followed, so the data passed to it stays an error.
   */
  private unionRecordSlots(union: Sync.UnionType, prefetchIndexes: boolean): { name: string; carried: readonly string[] }[] {
    const { TypeFlags } = this.host.backend.sync;
    const members = union.getTypes();
    if (!members.every((member) => member.flags & (TypeFlags.Object | TypeFlags.Intersection))) return [];
    const byName = new Map<string, Sync.Type[]>();
    for (const member of members) {
      // Each member as a plain props object is (see `recordSlots`): a list, a definition or a library's type is none, nor a
      // function (zustand's `set(partial: T | Partial<T> | ((state: T) => ...))` takes a value or an updater, no props).
      if (this.facts.isList(member) || this.facts.isDefinition(member) || this.facts.isApi(member)) return [];
      if (this.facts.callSignaturesOf(member).length) return [];
      const symbol = member.getSymbol();
      const mapped = member.flags & TypeFlags.Object && (member as Sync.ObjectType).objectFlags & this.host.backend.sync.ObjectFlags.Mapped;
      if (!mapped && symbol && symbol.declarations.some((declaration) => isPackagePath(declaration.path))) return [];
      const properties = this.facts.mayHold(prefetchIndexes ? this.facts.recordMembers(member)[0] : this.checker.getPropertiesOfType(member));
      const types = this.facts.typesOfSymbols(properties);
      properties.forEach((property, index) => {
        const known = byName.get(property.name);
        if (known) known.push(types[index]!);
        else byName.set(property.name, [types[index]!]);
      });
    }
    const slots: { name: string; carried: readonly string[] }[] = [];
    for (const [name, types] of byName) {
      const { carried } = this.memberCarried(types);
      if (carried?.length) slots.push({ name, carried });
    }
    return slots;
  }

  /**
   * The schema types a property of a union of props objects holds, from its type in each member that has it; instead, when
   * in some member it may hold data the compiler cannot follow (see `unionRecordSlots`), that type.
   */
  private memberCarried(types: readonly Sync.Type[]): { carried?: readonly string[]; unfollowed?: Sync.Type } {
    const { TypeFlags } = this.host.backend.sync;
    const plain = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.EnumLike |
      TypeFlags.ESSymbolLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Never;
    const carried = new Set<string>();
    for (const type of types) {
      const parts = type.flags & TypeFlags.Union ? (type as Sync.UnionType).getTypes() : [type];
      for (const part of parts) {
        if (part.flags & plain) continue;
        const names = part.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.NonPrimitive) ? [] : this.facts.carried(part);
        if (!names.length) return { unfollowed: type };
        for (const each of names) carried.add(each);
      }
    }
    return { carried: [...carried].sort() };
  }

  /** The schema types the values of a record type hold (`Record<string, Todo>`, `{ [id: string]: Todo }`), when it has no properties of its own. */
  protected recordValues(type: Sync.Type): readonly string[] | undefined {
    const base = this.facts.nonNullable(type);
    if (!(base.flags & this.host.backend.sync.TypeFlags.Object) || this.facts.isList(base)) return undefined;
    const [properties, indexes] = this.facts.recordMembers(base);
    const held = properties.length ? [] : [...new Set(indexes.flatMap((info) => this.facts.carried(info.valueType)))];
    return held.length ? held : undefined;
  }

  /**
   * Why a property of a union of props objects (`{ item: Todo; kind: 'a' } | { item: object; kind: 'b' }`) gets no fragment,
   * for a message; undefined when the type is no such union or the property gets one.
   */
  protected unionPropWhy(type: Sync.Type, name: string): string | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const base = this.facts.nonNullable(type);
    if (!(base.flags & TypeFlags.Union)) return undefined;
    const members = (base as Sync.UnionType).getTypes();
    if (!members.every((member) => member.flags & (TypeFlags.Object | TypeFlags.Intersection))) return undefined;
    const types = members.flatMap((member) => {
      const property = this.facts.propertyType(member, name);
      return property ? [property] : [];
    });
    if (!types.length) return undefined;
    const { carried, unfollowed } = this.memberCarried(types);
    if (unfollowed) {
      return `"${name}" is typed ${this.checker.typeToString(unfollowed)} in a member of the union ${this.checker.typeToString(type)}, which the ` +
        `compiler cannot follow the data into. Type "${name}" by a schema type (or a list of one, or either with null) in each member of the ` +
        'union that has it, and leave it out of the members that hold none';
    }
    if (carried!.length > 1 && !this.schema.typeConditionFor(carried!)) {
      const [first, second] = carried!;
      return `"${name}" is ${carried!.join(' in one member of the union and ')} in another, and no GraphQL type covers ${carried!.join(' | ')}, so ` +
        `they cannot share a fragment. Give it a name of its own in each member ({ ${name}: ${first}; ... } | { ` +
        `${second![0]!.toLowerCase()}${second!.slice(1)}: ${second}; ... }), and each gets one`;
    }
    return undefined;
  }

  /**
   * Members of a props object typed with some of a schema type's fields (`{ todo: Pick<Todo, 'text' | 'author'> }`, `Omit<>`,
   * `Partial<Pick<>>`, an interface that extends one) that hold a whole schema object (`author: User`, a list of them): one
   * slot each at the member's path, so what the function reads of it is followed, as for a parameter typed so itself. Its
   * other fields stay what the type states, selected where the data is passed.
   */
  protected projectedSlots(type: Sync.Type): { path: readonly string[]; carried: readonly string[] }[] {
    const { SymbolFlags, TypeFlags } = this.host.backend.sync;
    const base = type.flags === TypeFlags.Object ? type : this.facts.nonNullable(type);
    if (!(base.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.isList(base)) return [];
    const all = this.facts.mayHold(this.checker.getPropertiesOfType(base));
    // A method is a function, none of whose properties is a schema type's field (a Map's, a Promise's: most of a library's).
    const properties = all.filter((property) => !(property.flags & SymbolFlags.Method));
    if (!properties.length) return [];
    const types = this.facts.typesOfSymbols(properties);
    // What each member is without null and undefined, then the properties of those that are objects: a round trip each for
    // all the members, not one per member (most are a library's or a string: the props of an element, a Map's methods).
    const members = this.facts.nonNullableEach(types);
    const objects = members.flatMap((member, index) => (member.flags & (TypeFlags.Object | TypeFlags.Intersection) ? [index] : []));
    if (!objects.length) return [];
    const fields = this.facts.propertiesOfTypes(objects.map((index) => members[index]!));
    const slots: { path: readonly string[]; carried: readonly string[] }[] = [];
    objects.forEach((index, at) => {
      const member = members[index]!;
      // Asked only of a member that is some of a schema type's fields: whether it is the whole type (a slot of its own,
      // see `recordSlots`) or a list (whose members are its methods, none a field).
      if (!this.projectedFrom(fields[at]!) || this.facts.carried(member).length || this.facts.isList(member) || this.fixtureShape(member)) return;
      for (const inner of this.recordSlots(member)) slots.push({ path: [properties[index]!.name, inner.name], carried: inner.carried });
    });
    return slots;
  }

  /**
   * A mapped type of TactiQL's own packages over a schema type (`Answered<Query>` of a mock client's fixture, `Fixture<T>`):
   * what a test writes for the mock to answer, never data a query fetched. (Every mapped type the runtime declares over the
   * app's types is one of these; the app's data is typed by the generated module, `Pick<>`, `Omit<>`, or its own types.)
   */
  private fixtureShape(member: Sync.Type): boolean {
    const { ObjectFlags, TypeFlags } = this.host.backend.sync;
    // (With more beside it, `ExactFixture<>`'s check of the keys written: a fixture still.)
    if (member.flags & TypeFlags.Intersection) return (member as Sync.UnionOrIntersectionType).getTypes().some((part) => this.fixtureShape(part));
    if (!(member.flags & TypeFlags.Object) || !((member as Sync.ObjectType).objectFlags & ObjectFlags.Mapped)) return false;
    const declarations = member.getSymbol()?.declarations ?? [];
    return declarations.length > 0 && declarations.every((declaration) => !!tactiqlPackageOf(declaration.path));
  }

  /** memo comparators found, by function: why their parameters are not followed (see `comparatorWhy`). */
  private comparators = new Map<string, string | undefined>();

  /** A package's memo, also called through another name (`const compareWith = memo`). */
  protected memoComparator(call: Ast.CallExpression): Ast.Node | undefined {
    const compare = call.arguments[1];
    return compare && this.isMemoSignature(this.signatureOf(call)) ? compare : undefined;
  }

  protected isMemoSignature(signature: Sync.Signature): boolean {
    const declaration = signature.declaration;
    if (declaration?.kind !== this.kind.FunctionDeclaration || !isExternalPath(declaration.path)) return false;
    const fn = declaration.resolve() as Ast.FunctionDeclaration | undefined;
    return fn?.name?.text === 'memo';
  }

  protected comparatorMessage(row: Ast.Node, name?: string): string {
    const component = this.skipOuter(row);
    const shown = (this.isFnNode(component) && this.functionName(component)) || this.shortText(component);
    return `${name ? `"${name}"` : 'it'} is memo's comparator, which React calls with the props of "${shown}", and the compiler does not add what a ` +
      `comparator reads to the query. Compare the data by identity (before.todo === after.todo), or hand what it compares as a prop of its ` +
      `own where the data is passed (authorId={todo.author?.id}) and compare that`;
  }

  /**
   * Why a function's parameters hold data the compiler cannot trace when it is memo's comparator (`memo(Row, (before, after)
   * => ...)`, or a function of this module handed there by name): React calls it with the component's props, and what it
   * reads of them is not added to the query. Reading schema data there is TACTIQL1001; comparing the data by identity or
   * comparing other props reads none. (Following its reads into the component's fragment, as the component's own, is
   * not done.)
   */
  protected comparatorWhy(fn: FnNode): string | undefined {
    const key = keyOf(fn);
    if (this.comparators.has(key)) return this.comparators.get(key);
    const k = this.kind;
    const memoCall = (call: Ast.Node | undefined, argument: Ast.Node): Ast.CallExpression | undefined => {
      if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[1], argument)) return undefined;
      return this.memoComparator(call as Ast.CallExpression) ? call as Ast.CallExpression : undefined;
    };
    let argument: Ast.Node = fn;
    while (argument.parent && this.isWrapper(argument.parent)) argument = argument.parent;
    let call = memoCall(argument.parent, argument);
    let name = call ? undefined : fn.kind === k.FunctionDeclaration ? (fn as Ast.FunctionDeclaration).name?.text : undefined;
    const holder = this.skipOuter(fn).parent;
    if (!call && !name && holder?.kind === k.VariableDeclaration && (holder as Ast.VariableDeclaration).name.kind === k.Identifier) name = ((holder as Ast.VariableDeclaration).name as Ast.Identifier).text;
    if (!call && name) {
      const declared = fn.kind === k.FunctionDeclaration ? fn : holder;
      const find = (node: Ast.Node): void => {
        if (call) return;
        if (node.kind === k.Identifier && (node as Ast.Identifier).text === name) {
          // A call's second argument first, by syntax, then what the name is: a module that uses its functions otherwise
          // (`todos.map(label)`) asks the checker nothing here.
          const outer = this.outermost(node);
          const parent = outer.parent;
          if (parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[1], outer) && same(this.declarationOf(node), declared)) {
            call = memoCall(parent, outer);
          }
        }
        node.forEachChild(find);
      };
      fn.getSourceFile().forEachChild(find);
    }
    const why = call && this.comparatorMessage(call.arguments[0]!, name);
    this.comparators.set(key, why);
    return why;
  }

  /**
   * Whether all a function does with a prop typed with some of a schema type's fields is what the compiler follows, so that
   * its slots one member down (see `projectedSlots`) hold all it reads there: the prop is read by member (`todo.author`,
   * `const { author } = todo`), tested, or handed whole to a component or to a function of the project, and the function
   * itself is not handed to a library as a later argument (memo's comparator, which the library calls with the props).
   * Anything else (`get(todo, 'author.name')`, a table's `data: [row]`, a copy) takes the prop where the compiler does not
   * follow it: the prop gets no slots, and its whole schema object is said where the data is passed (TACTIQL1007), as
   * before such a prop had them. Only syntax: an alias of the prop (`const t = todo`) is taken out of sight too.
   */
  private projectionHeld(fn: FnNode, parameter: Ast.ParameterDeclaration, member: string): boolean {
    return !this.projectionBlock(fn, parameter, member);
  }

  /** The first use that keeps a prop typed with some of a schema type's fields from its slots (see `projectionHeld`). */
  protected projectionBlock(fn: FnNode, parameter: Ast.ParameterDeclaration, member: string): Ast.Node | undefined {
    const k = this.kind;
    if (!fn.body) return undefined;
    // The function handed to a call after its first argument (`memo(Row, sameAuthor)`): the library calls it.
    const names = new Set<string>();
    if (fn.kind === k.FunctionDeclaration && (fn as Ast.FunctionDeclaration).name) names.add((fn as Ast.FunctionDeclaration).name!.text);
    const holder = this.skipOuter(fn).parent;
    if (holder?.kind === k.VariableDeclaration && (holder as Ast.VariableDeclaration).name.kind === k.Identifier) {
      names.add(((holder as Ast.VariableDeclaration).name as Ast.Identifier).text);
    }
    let later: Ast.Node | undefined;
    const findLater = (node: Ast.Node): void => {
      if (later) return;
      if (node.kind === k.Identifier && names.has((node as Ast.Identifier).text)) {
        const outer = this.outermost(node);
        const call = outer.parent;
        if (call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments.some((argument, at) => at > 0 && same(argument, outer))) later = node;
      }
      node.forEachChild(findLater);
    };
    if (names.size) fn.getSourceFile().forEachChild(findLater);
    if (later) return later;
    // The names the prop goes by in the body: the binding of the member, or the props object it is read from.
    const props = new Set<string>();
    const bound = new Set<string>();
    const name = parameter.name;
    if (name.kind === k.Identifier) props.add((name as Ast.Identifier).text);
    else if (name.kind === k.ObjectBindingPattern) {
      for (const element of (name as Ast.ObjectBindingPattern).elements) {
        const local = element.name;
        if (!local) continue;
        if (element.dotDotDotToken) {
          if (local.kind === k.Identifier) props.add((local as Ast.Identifier).text);
          continue;
        }
        const key = element.propertyName ?? local;
        if (key.kind !== k.Identifier || (key as Ast.Identifier).text !== member) continue;
        // `{ todo: { author } }`: taken apart where it is received.
        if (local.kind !== k.Identifier) continue;
        bound.add((local as Ast.Identifier).text);
      }
    } else return parameter;
    let blocked: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (blocked) return;
      if (node.kind === k.Identifier && !this.isDeclarationName(node)) {
        const text = (node as Ast.Identifier).text;
        if (bound.has(text) ? !this.projectionUseHeld(node) : props.has(text) && !this.propsUseHeld(node, member, bound)) blocked = node;
      }
      node.forEachChild(visit);
    };
    // A name the walk binds (`const { todo } = props`) may be used above where it is bound, in a function written there
    // (`const name = () => get(todo, 'author.name')`, a hoisted declaration): the walk is made again until it binds no
    // new name, so that every use of each is looked at. It ends: `bound` only grows, and only by names written in `fn`.
    for (let size = -1; !blocked && size !== bound.size;) {
      size = bound.size;
      fn.body.forEachChild(visit);
    }
    return blocked;
  }

  /** The expression a node is the value of, through parentheses, `!` and `as` (see `skipOuter`). */
  protected outermost(node: Ast.Node): Ast.Node {
    const k = this.kind;
    let outer = node;
    while (outer.parent && [k.ParenthesizedExpression, k.NonNullExpression, k.AsExpression, k.SatisfiesExpression, k.TypeAssertionExpression].includes(outer.parent.kind)) outer = outer.parent;
    return outer;
  }

  /** Whether a name is the one a declaration or a binding gives, or a property's name, not a use of a value. */
  protected isDeclarationName(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return false;
    if ((parent.kind === k.PropertyAccessExpression) && same((parent as Ast.PropertyAccessExpression).name, node)) return true;
    if ((parent.kind === k.PropertyAssignment || parent.kind === k.BindingElement || parent.kind === k.VariableDeclaration || parent.kind === k.Parameter ||
      parent.kind === k.FunctionDeclaration || parent.kind === k.JsxAttribute) && same((parent as { name?: Ast.Node }).name, node)) return true;
    return parent.kind === k.BindingElement && same((parent as Ast.BindingElement).propertyName, node);
  }

  /** A use of the prop typed with some fields (see `projectionHeld`): read by member, tested, taken apart, or handed whole to a component or a function of the project. */
  private projectionUseHeld(node: Ast.Node): boolean {
    const k = this.kind;
    const outer = this.outermost(node);
    const parent = outer.parent;
    if (!parent) return false;
    switch (parent.kind) {
      case k.PropertyAccessExpression:
        return same((parent as Ast.PropertyAccessExpression).expression, outer);
      case k.ElementAccessExpression:
        return same((parent as Ast.ElementAccessExpression).expression, outer) &&
          [k.StringLiteral, k.NoSubstitutionTemplateLiteral].includes((parent as Ast.ElementAccessExpression).argumentExpression.kind);
      case k.VariableDeclaration:
        return (parent as Ast.VariableDeclaration).name.kind === k.ObjectBindingPattern;
      case k.PrefixUnaryExpression:
      case k.TypeOfExpression:
      case k.IfStatement:
        return true;
      case k.ConditionalExpression:
        return same((parent as Ast.ConditionalExpression).condition, outer);
      case k.BinaryExpression: {
        const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
        return [k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken].includes(operator) ||
          ([k.AmpersandAmpersandToken, k.BarBarToken, k.QuestionQuestionToken].includes(operator) && same((parent as Ast.BinaryExpression).left, outer));
      }
      case k.JsxExpression:
        return parent.parent?.kind === k.JsxAttribute;
      case k.JsxSpreadAttribute:
        return true;
      case k.ShorthandPropertyAssignment:
      case k.PropertyAssignment: {
        // `Next({ todo, flag })`: an object written as the argument of a function of the project.
        const object = parent.parent;
        return !!object && object.kind === k.ObjectLiteralExpression && this.projectCallArgument(this.outermost(object));
      }
      case k.ArrayLiteralExpression: {
        // The dependencies of a hook (`useMemo(() => ..., [todo])`): only the identity is read.
        const call = this.outermost(parent).parent;
        return call?.kind === k.CallExpression && !same((call as Ast.CallExpression).arguments[0], this.outermost(parent)) &&
          /^use[A-Z]\w*$/.test(this.calleeText(call as Ast.CallExpression).split('.').at(-1) ?? '');
      }
      default:
        return this.projectCallArgument(outer);
    }
  }

  /** Whether an expression is an argument of a call of a function of the project, written with a body. */
  private projectCallArgument(outer: Ast.Node): boolean {
    const call = outer.parent;
    if (call?.kind !== this.kind.CallExpression || !(call as Ast.CallExpression).arguments.some((argument) => same(argument, outer))) return false;
    let declaration = this.declarationOf((call as Ast.CallExpression).expression);
    if (declaration?.kind === this.kind.VariableDeclaration) declaration = (declaration as Ast.VariableDeclaration).initializer;
    declaration = declaration && this.skipOuter(declaration);
    return !!declaration && this.isFnNode(declaration) && !!declaration.body && !isExternalPath(declaration.getSourceFile().fileName);
  }

  /** A use of the props object a prop typed with some fields is read from (see `projectionHeld`): its member read as the prop, others read, spread on to an element, or taken apart. */
  private propsUseHeld(node: Ast.Node, member: string, bound: Set<string>): boolean {
    const k = this.kind;
    const outer = this.outermost(node);
    const parent = outer.parent;
    if (!parent) return false;
    if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, outer)) {
      return (parent as Ast.PropertyAccessExpression).name.text !== member || this.projectionUseHeld(parent);
    }
    if (parent.kind === k.JsxSpreadAttribute) return true;
    if (parent.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).name.kind === k.ObjectBindingPattern) {
      for (const element of ((parent as Ast.VariableDeclaration).name as Ast.ObjectBindingPattern).elements) {
        const local = element.name;
        if (element.dotDotDotToken || !local) return false;
        const key = element.propertyName ?? local;
        if (key.kind === k.Identifier && (key as Ast.Identifier).text === member && local.kind === k.Identifier) bound.add((local as Ast.Identifier).text);
      }
      return true;
    }
    return this.projectCallArgument(outer);
  }

  /**
   * The type of what a parameter is given: its own, or, for one the app types by the fields it reads (`(t: { details: {
   * summary: string } }) => ...`, an interface, a `Pick`) where the place the function is handed to calls it with schema
   * data (a listener `(v: E[K]) => void` of a `Bus<{ pick: Todo }>`, an item of a list of `(t: Todo) => string`), the type
   * that place gives it. What it reads is then read of that data: followed where the place calls it, or said where nothing
   * does (TACTIQL1020), never lost to the plain type.
   */
  protected parameterDataType(fn: FnNode, parameter: Ast.ParameterDeclaration): Sync.Type {
    const key = keyOf(parameter);
    const known = this.dataTypes.get(key);
    if (known) return known;
    const own = this.typeAt(parameter);
    const found = this.contextualData(fn, parameter, own) ?? own;
    this.dataTypes.set(key, found);
    return found;
  }

  /**
   * The schema types a node's value carries; for a use of a parameter typed by the plain values it reads, those of the
   * data the place it is handed to gives it (`readText(t)` in `(t: { text: string }) => readText(t)` on a bus of todos
   * hands a todo on), as for the parameter itself (see `parameterDataType`).
   */
  protected override carriedAt(node: Ast.Node): readonly string[] {
    const own = super.carriedAt(node);
    if (own.length || node.kind !== this.kind.Identifier || !this.retypedNames().has((node as Ast.Identifier).text) || this.isDeclarationName(node)) return own;
    const parameter = this.parameterNamed(node as Ast.Identifier);
    return parameter ? this.facts.carried(this.parameterDataType(parameter.parent as FnNode, parameter)) : own;
  }

  /** The parameter a name refers to, by the syntax: one of the nearest function around it that declares it. */
  private parameterNamed(name: Ast.Identifier): Ast.ParameterDeclaration | undefined {
    for (let node = name.parent; node; node = node.parent) {
      if (!this.isFnNode(node)) continue;
      const parameter = (node as FnNode).parameters.find((each) => each.name.kind === this.kind.Identifier && (each.name as Ast.Identifier).text === name.text);
      if (parameter) return parameter;
    }
    return undefined;
  }

  /**
   * The names of parameters this module may read as the data their function is handed (see `placesHandedTo`): typed by
   * plain values of the schema's fields, or untyped in a function a typed `const` holds. Only syntax goes into it.
   */
  private retypedNames(): ReadonlySet<string> {
    if (this.retyped) return this.retyped;
    const k = this.kind;
    const names = new Set<string>();
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Parameter) {
        const parameter = node as Ast.ParameterDeclaration;
        const holder = this.outermost(parameter.parent).parent;
        if (parameter.name.kind === k.Identifier && (parameter.type ? this.plainTypeNode(parameter.type, 0)
          : holder?.kind === k.VariableDeclaration && !!(holder as Ast.VariableDeclaration).type)) names.add((parameter.name as Ast.Identifier).text);
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    return this.retyped = names;
  }

  private contextualData(fn: FnNode, parameter: Ast.ParameterDeclaration, own: Sync.Type): Sync.Type | undefined {
    const { TypeFlags } = this.host.backend.sync;
    if (parameter.dotDotDotToken || !(own.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union))) return undefined;
    // (The syntax first: most functions are handed nowhere, or take a parameter of a type of a library.)
    const places = this.placesHandedTo(fn, parameter);
    // (A list of them only for a function written in place: one handed by name is followed with the rows where it goes, see
    // `followHanded`.)
    if (!places.length || (this.facts.isList(own) && !places.every((place) => same(this.skipOuter(place.node), fn)))) return undefined;
    const index = fn.parameters.findIndex((candidate) => same(candidate, parameter));
    if (index < 0) return undefined;
    let typed: boolean | undefined;
    // (A type that holds the data already is read as it is: asked only once the place gives it the data.)
    const read = (given: Sync.Type) => (typed ??= this.facts.carried(own).length > 0 || this.recordSlots(own).length > 0 ||
      this.heldTypenames(own).length > 0) ? undefined : given;
    for (const place of places) {
      if (!this.genericPlace(place.node, index, place.member)) continue;
      if (place.named && !this.refersTo(place.named.declared, place.named.use)) continue;
      let context = this.checker.getContextualType(place.node as Ast.Expression);
      if (context && place.member !== undefined) context = this.facts.propertyType(this.withoutNullish(context), place.member);
      if (!context) continue;
      for (const signature of this.facts.callSignaturesOf(this.withoutNullish(context))) {
        const given = this.facts.parameterType(signature, index);
        // Rows that hold the data in a member (`{ todo: Todo }`) at a project callee: that callee's body is followed with
        // them (see `followThroughGeneric`), which finds the reads of the function's own type.
        const parent = place.node.parent;
        if (!this.facts.carried(given).length && !(this.recordSlots(given).length && parent && this.isCallLike(parent) && this.isExternalCallLike(parent))) continue;
        return read(given);
      }
      const alongside = this.dataAlongside(place.node, place.member, index);
      if (alongside) return read(alongside);
    }
    return undefined;
  }

  /**
   * Where a function is handed on as a value, for the type each place gives it: a function literal where it is written
   * (an argument, an element, a property, a prop), or each use of the name it is declared or held by that hands it on;
   * a method of an object literal, the object at the method's name. None for a parameter whose type is written as no
   * plain values of the schema's fields (see `plainTypeNode`), or left to what holds the function where nothing does.
   * Only syntax goes into it until a name is handed on.
   */
  private placesHandedTo(fn: FnNode, parameter: Ast.ParameterDeclaration): { node: Ast.Node; member?: string; named?: { declared: Ast.Identifier; use: Ast.Identifier } }[] {
    const k = this.kind;
    const plain = !!parameter.type && this.plainTypeNode(parameter.type, 0);
    if (fn.kind === k.MethodDeclaration) {
      const name = this.nameOfProperty((fn as Ast.MethodDeclaration).name);
      return plain && fn.parent?.kind === k.ObjectLiteralExpression && name !== undefined ? [{ node: this.outermost(fn.parent), member: name }] : [];
    }
    let name: Ast.Node | undefined;
    if (fn.kind === k.FunctionDeclaration) name = plain ? (fn as Ast.FunctionDeclaration).name : undefined;
    else if (this.isFunctionLiteral(fn)) {
      const outer = this.outermost(fn);
      const holder = outer.parent;
      if (holder?.kind === k.VariableDeclaration && same((holder as Ast.VariableDeclaration).initializer, outer)) {
        // (Untyped, typed by what holds it: `const h: On<{ text: string }> = (t) => ...`.)
        if (plain || (!parameter.type && !!(holder as Ast.VariableDeclaration).type)) name = (holder as Ast.VariableDeclaration).name;
      } else if (plain && this.handedPosition(outer)) {
        return [{ node: outer }];
      }
    }
    if (name?.kind !== k.Identifier) return [];
    // (Uses of the name by the syntax: `contextualData` asks which are references to this function only of one it takes.)
    return (this.handedNames().get((name as Ast.Identifier).text) ?? []).filter((use) => !same(use, name))
      .map((use) => ({ node: this.outermost(use), named: { declared: name as Ast.Identifier, use } }));
  }

  /** Whether `use` is a reference to the binding `declared` names, in this module. */
  private refersTo(declared: Ast.Identifier, use: Ast.Identifier): boolean {
    const symbol = this.symbolAt(declared);
    return !!symbol && this.referencesTo(symbol).some((handle) => same(handle.resolve(), use));
  }

  /**
   * Whether a function is handed to a function of the project that declares the parameter it calls it with as one of
   * its type parameters (`on<K extends keyof E>(key: K, handler: (value: E[K]) => void)`, `formatAll<V>(formats: { [key:
   * string]: (value: V) => string }, value: V)`), through the objects and lists it is in: such a callee hands it data it
   * was given, which no call of it there shows. Not a callee that declares the data's own type (`renderItem: (todo:
   * Todo) => ...`): its calls of the function with data are followed, and select what the function's own type names
   * (see `spreadEach`); nor a library's, which does that where the rows go for a function handed by name, nor a place
   * in no call.
   */
  private genericPlace(node: Ast.Node, index: number, member?: string): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const found = this.placeCall(node, member);
    if (!found) return false;
    const { call: parent, at, path } = found;
    // A library's: one written in place as its argument gets what the library is given alongside (`todos.map((t: {
    // text: string }) => t.text)`: was nothing read), as one written untyped does (see `callbackAt`).
    // (Only where the call is given the data, its receiver or another argument: `flags.some((e: Flag) => ...)` of plain
    // objects asks the checker nothing more.)
    if (this.isExternalCallLike(parent)) {
      if (path.length || !this.isFunctionLiteral(this.skipOuter(node))) return false;
      const receiver = parent.kind === k.CallExpression ? this.calleeMember((parent as Ast.CallExpression).expression)?.receiver : undefined;
      return [receiver, ...((parent as Ast.CallExpression).arguments ?? [])].some((given) => !!given && !same(given, at) && this.carriedAt(given).length > 0);
    }
    const argument = parent.kind === k.CallExpression || parent.kind === k.NewExpression ? ((parent as Ast.CallExpression).arguments ?? []).findIndex((each) => same(each, at)) : 0;
    if (argument < 0) return false;
    const callee = this.calleeFunction(parent);
    // By the type written there where it says (see `writtenGeneric`), else by the checker's.
    const written = callee?.parameters[argument]?.type ? writtenGeneric(this.kind, (name) => this.nameOfProperty(name), callee, callee.parameters[argument]!.type!, path, index) : undefined;
    if (written !== undefined) return written;
    const context = { node: parent, fn: callee, entry: undefined };
    const declared = this.expectedAtPath(context, argument, path, node) ?? this.indexedAtPath(this.expectedAtPath(context, argument, [], node), path);
    const callable = declared && this.constraintOf(this.withoutNullish(declared));
    const signatures = callable ? this.facts.callSignaturesOf(callable) : [];
    return signatures.length > 0 && signatures.every((signature) => {
      const given = this.facts.parameterType(signature, index);
      return this.isGenericData(given) || !!(given.flags & (TypeFlags.IndexedAccess | TypeFlags.Conditional)) || this.mentionsTypeParameter(given, 0);
    });
  }

  /**
   * The call a value is handed to through the objects, lists and props it stands in, with its argument (or the element)
   * and the path to the value in it; `member` starts the path (a method of an object literal, at the object).
   */
  private placeCall(node: Ast.Node, member: string | undefined): { call: CallLike; at: Ast.Node; path: string[] } | undefined {
    const k = this.kind;
    const path: string[] = member === undefined ? [] : [member];
    let at = node;
    for (let depth = 0; at.parent && depth < 12; at = at.parent, depth++) {
      const parent = at.parent;
      if (this.isCallLike(parent)) return { call: parent, at, path };
      if (parent.kind === k.PropertyAssignment) {
        const name = this.nameOfProperty((parent as Ast.PropertyAssignment).name);
        if (name === undefined) return undefined;
        path.unshift(name);
      } else if (parent.kind === k.ShorthandPropertyAssignment) {
        path.unshift(((parent as Ast.ShorthandPropertyAssignment).name as Ast.Identifier).text);
      } else if (parent.kind === k.ArrayLiteralExpression) {
        path.unshift(ELEMENT);
      } else if (parent.kind === k.JsxAttribute) {
        const name = (parent as Ast.JsxAttribute).name;
        if (name.kind !== k.Identifier) return undefined;
        path.unshift((name as Ast.Identifier).text);
      } else if (![k.ObjectLiteralExpression, k.ParenthesizedExpression, k.AsExpression, k.SatisfiesExpression, k.JsxExpression, k.JsxAttributes].includes(parent.kind)) {
        return undefined;
      }
    }
    return undefined;
  }

  /**
   * At a generic place whose type parameter the checker inferred from the function's own parameter type (a method
   * signature's parameters are bivariant: `run<V>(config: { get(value: V): string }, value: V)` given `{ get: (t: {
   * text: string }) => ... }` and a todo infers `V` as `{ text: string }`), the data the call hands alongside for that
   * type parameter: the argument of each other parameter the callee types as it.
   */
  private dataAlongside(node: Ast.Node, member: string | undefined, index: number): Sync.Type | undefined {
    const found = this.placeCall(node, member);
    if (!found || this.isExternalCallLike(found.call) || (found.call.kind !== this.kind.CallExpression && found.call.kind !== this.kind.NewExpression)) return undefined;
    const args = (found.call as Ast.CallExpression).arguments;
    const argument = args.findIndex((each) => same(each, found.at));
    const callee = argument < 0 ? undefined : this.calleeFunction(found.call);
    const parameter = callee?.parameters[argument];
    if (!callee || !parameter) return undefined;
    const declared = this.indexedAtPath(this.typeAt(parameter), found.path);
    const callable = declared && this.withoutNullish(declared);
    for (const signature of callable ? this.facts.callSignaturesOf(callable) : []) {
      const wanted = this.withoutNullish(this.facts.parameterType(signature, index));
      if (!wanted.isTypeParameter()) continue;
      for (const [other, each] of callee.parameters.entries()) {
        const given = args[other];
        if (other === argument || !given || each.dotDotDotToken || this.withoutNullish(this.typeAt(each)).id !== wanted.id) continue;
        const type = this.typeAt(given);
        if (this.facts.carried(type).length) return type;
      }
    }
    return undefined;
  }

  /**
   * Whether a parameter type is one of a function's own type parameters (`item: T`), or with `list` a list of one
   * (`items: readonly T[]`): what a generic helper hands a callback typed so is what its caller gave it.
   */
  protected ownTypeParameterAt(owner: { readonly typeParameters?: Ast.NodeArray<Ast.TypeParameterDeclaration> }, type: Sync.Type, list?: boolean): boolean {
    const own = (each: Sync.Type) => each.isTypeParameter() && !!owner.typeParameters?.some((declared) => this.typeAt(declared.name).id === each.id);
    const bare = this.withoutNullish(type);
    if (!list) return own(bare);
    if (!this.facts.isList(bare)) return false;
    const items = this.listItemTypes(bare);
    return items.length > 0 && items.every((item) => own(this.withoutNullish(item)));
  }

  /**
   * Whether a call of a function of the project calls the function handed as `input` with the data handed alongside, as a
   * library's list method does: its parameter there is a function whose parameters its own type parameters type
   * (`each<T>(items: readonly T[], show: (item: T) => unknown)`, or `show: (items: readonly T[]) => unknown`). Its body
   * calls it with what it was given (see `callbackParameter`), so what is handed there is judged at this call.
   */
  protected helperCalls(node: CallLike, input: { readonly index: number; readonly name: string | undefined; readonly nested?: readonly string[] }): boolean {
    if (input.name !== undefined || input.nested || !this.isCallLike(node)) return false;
    // (No function handed there, `useForm(initial, undefined, options)`: nothing to judge.)
    const argument = node.kind === this.kind.CallExpression ? (node as Ast.CallExpression).arguments[input.index] : undefined;
    const bare = argument && this.skipOuter(argument);
    if (bare && (bare.kind === this.kind.NullKeyword || (bare.kind === this.kind.Identifier && (bare as Ast.Identifier).text === 'undefined'))) return false;
    if (this.isExternalCallLike(node)) return false;
    const callee = this.calleeFunction(node);
    const parameter = callee?.typeParameters?.length ? callee.parameters[input.index] : undefined;
    if (!callee || !parameter?.type || parameter.dotDotDotToken) return false;
    return this.callbackTypedByOwn(callee, parameter.type, undefined);
  }

  /**
   * By the syntax alone (asks the checker nothing): whether a type written for a parameter of `owner` is a function type,
   * also beside `undefined` or `null`, whose parameter `at` (any, when undefined) is one of `owner`'s own type parameters,
   * or a list of one (`(item: T) => R`, `(items: readonly T[]) => R`); with `list`, only a list of one.
   */
  protected callbackTypedByOwn(owner: { readonly typeParameters?: Ast.NodeArray<Ast.TypeParameterDeclaration> }, type: Ast.TypeNode, at: number | undefined, list?: boolean): boolean {
    const k = this.kind;
    const own = new Set((owner.typeParameters ?? []).map((declared) => declared.name.text));
    if (!own.size) return false;
    const named = (type: Ast.TypeNode | undefined, items: boolean): boolean => {
      if (!type) return false;
      if (type.kind === k.ParenthesizedType) return named((type as Ast.ParenthesizedTypeNode).type, items);
      if (type.kind === k.TypeOperator) return items && named((type as Ast.TypeOperatorNode).type, items);
      if (type.kind === k.ArrayType) return items && named((type as Ast.ArrayTypeNode).elementType, false);
      if (type.kind !== k.TypeReference) return false;
      const reference = type as Ast.TypeReferenceNode;
      const name = reference.typeName.kind === k.Identifier ? (reference.typeName as Ast.Identifier).text : undefined;
      if (name === 'Array' || name === 'ReadonlyArray') return items && named(reference.typeArguments?.[0], false);
      return !items && name !== undefined && own.has(name) && !reference.typeArguments?.length;
    };
    const callable = (type: Ast.TypeNode): boolean => {
      if (type.kind === k.ParenthesizedType) return callable((type as Ast.ParenthesizedTypeNode).type);
      if (type.kind === k.UnionType) {
        const members = (type as Ast.UnionTypeNode).types.filter((member) => member.kind !== k.UndefinedKeyword &&
          !(member.kind === k.LiteralType && (member as Ast.LiteralTypeNode).literal.kind === k.NullKeyword));
        return members.length === 1 && callable(members[0]!);
      }
      if (type.kind !== k.FunctionType) return false;
      const parameters = (type as Ast.FunctionTypeNode).parameters;
      return parameters.some((each, index) => (at === undefined || index === at) && !each.dotDotDotToken &&
        (list ? named(each.type, true) : named(each.type, false) || (at === undefined && named(each.type, true))));
    };
    return callable(type);
  }

  /** A path into a type that also goes through its index signatures (`{ [key: string]: (value: V) => string }`). */
  private indexedAtPath(type: Sync.Type | undefined, path: readonly string[]): Sync.Type | undefined {
    const { IndexKind } = this.host.backend.sync;
    for (const segment of path) {
      if (!type) return undefined;
      type = this.withoutNullish(this.constraintOf(type));
      type = segment === ELEMENT ? this.checker.getIndexTypeOfType(type, IndexKind.Number) :
        this.facts.propertyType(type, segment) ?? this.checker.getIndexTypeOfType(type, IndexKind.String);
    }
    return type;
  }

  /** Whether an expression is handed on where it stands: an argument, an element of a list, a property's value, a prop. */
  private handedPosition(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return false;
    if (this.isCallLike(parent)) return (parent.arguments ?? []).some((argument) => same(argument, node));
    if (parent.kind === k.PropertyAssignment) return same((parent as Ast.PropertyAssignment).initializer, node);
    return parent.kind === k.ArrayLiteralExpression || parent.kind === k.JsxExpression || parent.kind === k.ShorthandPropertyAssignment;
  }

  /** The names this module hands on where they stand (see `handedPosition`), by the syntax alone. */
  private handedNames(): ReadonlyMap<string, readonly Ast.Identifier[]> {
    if (this.handed) return this.handed;
    const k = this.kind;
    const names = new Map<string, Ast.Identifier[]>();
    const add = (name: Ast.Identifier) => {
      const uses = names.get(name.text);
      if (uses) uses.push(name);
      else names.set(name.text, [name]);
    };
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Identifier && !this.isDeclarationName(node) && this.handedPosition(this.outermost(node))) add(node as Ast.Identifier);
      if (node.kind === k.ShorthandPropertyAssignment) add((node as Ast.ShorthandPropertyAssignment).name as Ast.Identifier);
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    return this.handed = names;
  }

  /**
   * Whether a parameter's type is written as plain values of the schema's fields: an object type naming one of them
   * (`{ text: string }`), a type of the project (an interface, an alias, of this module or imported from it), or one made
   * of those (`Pick<Item, 'text'>`, an intersection, a union). Not a type of a library (`ChangeEvent<HTMLInputElement>`,
   * `React.MouseEvent`), nor a list or a primitive written so.
   */
  private plainTypeNode(type: Ast.TypeNode, depth: number): boolean {
    const k = this.kind;
    if (depth > 4) return false;
    switch (type.kind) {
      case k.TypeLiteral:
        return (type as Ast.TypeLiteralNode).members.some((member) => {
          const name = this.nameOfProperty((member as { name?: Ast.Node }).name);
          return name !== undefined && this.schema.isFieldName(name);
        });
      case k.ParenthesizedType:
        return this.plainTypeNode((type as Ast.ParenthesizedTypeNode).type, depth + 1);
      // A list of them (`readonly { text: string }[]`): handed a list of the data.
      case k.ArrayType:
        return this.plainTypeNode((type as Ast.ArrayTypeNode).elementType, depth + 1);
      case k.TypeOperator:
        return this.plainTypeNode((type as Ast.TypeOperatorNode).type, depth + 1);
      case k.IntersectionType:
      case k.UnionType:
        return (type as Ast.UnionTypeNode).types.some((member) => this.plainTypeNode(member, depth + 1));
      case k.TypeReference: {
        const reference = type as Ast.TypeReferenceNode;
        if (reference.typeName.kind !== k.Identifier) return false;
        const name = (reference.typeName as Ast.Identifier).text;
        if (this.ownTypeNames().has(name)) return true;
        return (UTILITY_TYPES.has(name) || name === 'Array' || name === 'ReadonlyArray') && !!reference.typeArguments?.length &&
          this.plainTypeNode(reference.typeArguments[0]!, depth + 1);
      }
      default:
        return false;
    }
  }

  /** The names of types this module declares or imports from a module of the project (a relative path), by the syntax. */
  private ownTypeNames(): ReadonlySet<string> {
    if (this.ownTypes) return this.ownTypes;
    const k = this.kind;
    const names = new Set<string>();
    for (const statement of this.sourceFile.statements) {
      if (statement.kind === k.InterfaceDeclaration || statement.kind === k.TypeAliasDeclaration || statement.kind === k.ClassDeclaration) {
        const name = (statement as Ast.InterfaceDeclaration).name;
        if (name) names.add(name.text);
      }
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      const from = declaration.moduleSpecifier.kind === k.StringLiteral ? (declaration.moduleSpecifier as Ast.StringLiteral).text : '';
      const bindings = declaration.importClause?.namedBindings;
      if (!from.startsWith('.') || bindings?.kind !== k.NamedImports) continue;
      for (const element of (bindings as Ast.NamedImports).elements) names.add(element.name.text);
    }
    return this.ownTypes = names;
  }

  /** The fragments a function owns, one per parameter slot that receives schema data. */
  entryOf(fn: FnNode): Entry | undefined {
    const key = keyOf(fn);
    let entry = this.entries.get(key);
    if (entry !== undefined) return entry ?? undefined;
    entry = null;
    this.entries.set(key, entry);

    // An inline comparator would take the component's name and create a second fragment for the same prop.
    const argument = this.outermost(fn);
    if (argument.parent?.kind === this.kind.CallExpression && same((argument.parent as Ast.CallExpression).arguments[1], argument) &&
        this.memoComparator(argument.parent as Ast.CallExpression)) return undefined;
    const callback = fn.body ? this.callbackOf(fn) : undefined;
    if (!fn.body || this.pagesOf(fn) || this.watchOf(fn) || this.refetchFromOf(fn) || (callback && !callback.bound) || this.reducerOf(fn)) return undefined;
    const { TypeFlags } = this.host.backend.sync;
    const slots: Slot[] = [];
    let name: string | undefined;
    let prefix: string | undefined;
    const add = (index: number, path: readonly string[], label: string, carried: readonly string[], node: Ast.Node, props?: Sync.Type) => {
      if (prefix === undefined) {
        name ??= callback?.bound ? this.boundName(fn as CallbackFn, callback.bound) : this.actionName(fn) ?? this.propertyOrdinal(fn) ?? this.nestedOrdinal(fn) ?? this.functionName(fn) ?? this.returnedName(fn) ?? this.elementName(fn) ?? this.defaultName(fn);
        if (!name) return;
        prefix = callback?.bound ? name : this.qualifiedName(name);
      }
      const on = this.schema.typeConditionFor(carried);
      if (!on) {
        // A prop of a union of props objects that is a schema type in one member and another in the next: what works instead.
        const members = props && this.unionPropWhy(props, label);
        this.report('error', codes.typeCondition, node, members ? `${members}.` : `No GraphQL type covers ${carried.join(' | ')}, so "${label}" cannot become a fragment.`);
        return;
      }
      slots.push({ index, path, on, fragment: `${prefix}_${graphqlName(label)}` });
    };

    fn.parameters.forEach((parameter, index) => {
      if (parameter.dotDotDotToken) return;
      const paramName = parameter.name.kind === this.kind.Identifier ? (parameter.name as Ast.Identifier).text : undefined;
      if (paramName === 'this') return;
      const type = this.parameterDataType(fn, parameter);
      const relevant = TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection | TypeFlags.TypeParameter;
      if (!(type.flags & relevant)) return;
      const carried = this.facts.carried(type);
      if (carried.length) {
        add(index, [], paramName ?? `arg${index}`, carried, parameter);
        return;
      }
      for (const slot of this.recordSlots(type)) add(index, [slot.name], slot.name, slot.carried, parameter, type);
      const projected = this.projectedSlots(type);
      const held = new Map<string, boolean>();
      for (const slot of projected) {
        const member = slot.path[0]!;
        if (!held.has(member)) held.set(member, this.projectionHeld(fn, parameter, member));
        if (held.get(member)) add(index, slot.path, slot.path.join('_'), slot.carried, parameter);
      }
    });

    if (!slots.length) return undefined;
    entry = { file: this.file, name: name!, slots };
    this.entries.set(key, entry);
    return entry;
  }

  /**
   * Name of a function literal handed to a project function that calls it:
   * `<Module>_<function>_<prop or callee>`, with an ordinal when the function hands over
   * more than one under that name. Only syntax goes into it.
   */
  private boundName(fn: CallbackFn, bound: BoundSite): string {
    const bases = this.boundBases();
    return bases.get(keyOf(fn)) ?? `${this.qualifiedName(this.ownerName(fn))}_${graphqlName(bound.path[0] ?? this.calleeText(bound.node))}`;
  }

  /**
   * The name of a function literal or method written as a property (`{ cell: (todo) =>
   * ... }`, `{ cell(todo) { ... } }`, `cells.cell = (todo) => ...`) when another one before it in this module goes by the
   * same name: with an ordinal, `cell_2`, so the items of a list of them (`[{ cell: ... },
   * { cell: ... }]`) each own a fragment. Only syntax goes into it.
   */
  private propertyOrdinal(fn: FnNode): string | undefined {
    const k = this.kind;
    const named = (candidate: FnNode): string | undefined => {
      if (candidate.kind === k.MethodDeclaration && candidate.parameters.length && candidate.parent?.kind === k.ObjectLiteralExpression) return this.functionName(candidate);
      if (!this.isFunctionLiteral(candidate) || !candidate.parameters.length) return undefined;
      let node: Ast.Node = candidate;
      while (node.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.AsExpression || node.parent.kind === k.SatisfiesExpression)) node = node.parent;
      return node.parent?.kind === k.PropertyAssignment || node.parent?.kind === k.BinaryExpression ? this.functionName(candidate) : undefined;
    };
    const name = named(fn);
    if (name === undefined) return undefined;
    if (!this.propertyOrdinals) {
      this.propertyOrdinals = new Map();
      const counts = new Map<string, number>();
      this.prepare();
      for (const other of [...this.functions].sort((a, b) => a.pos - b.pos)) {
        const base = named(other);
        if (base === undefined) continue;
        const ordinal = (counts.get(base) ?? 0) + 1;
        counts.set(base, ordinal);
        if (ordinal > 1) this.propertyOrdinals.set(keyOf(other), `${base}_${ordinal}`);
      }
    }
    return this.propertyOrdinals.get(keyOf(fn));
  }

  /**
   * The name of a function written inside another one (`const show = (t: Todo) => ...` of a component) where one before it in
   * this module, or one of the module itself, has the same name and gets data in a parameter written the same: with an
   * ordinal, `show_2`, so that two components may each have their `show`, and one call be given two functions in place.
   */
  private nestedOrdinal(fn: FnNode): string | undefined {
    if (!this.nestedOrdinals) {
      this.nestedOrdinals = new Map();
      const groups = new Map<string, FnNode[]>();
      const inside = (each: FnNode) => {
        for (let node = each.parent; node; node = node.parent) if (this.isFnNode(node)) return true;
        return false;
      };
      this.prepare();
      for (const other of [...this.functions].sort((a, b) => Number(inside(a)) - Number(inside(b)) || a.pos - b.pos)) {
        const name = other.body && other.parameters.length && other.kind !== this.kind.MethodDeclaration ? this.functionName(other) : undefined;
        if (name !== undefined) groups.set(name, [...groups.get(name) ?? [], other]);
      }
      const holds = (type: Sync.Type) => this.facts.carried(type).length > 0 || this.typeHolds(type);
      // The names its slots may have: a parameter's, or those of the properties of one that is no data itself (props).
      const labels = (each: FnNode) => each.parameters.flatMap((parameter) => {
        const type = this.parameterDataType(each, parameter);
        return !holds(type) ? [] : this.facts.carried(type).length ? [this.text(parameter.name)] : this.checker.getPropertiesOfType(type).map((property) => property.name);
      });
      for (const [name, group] of groups) {
        if (group.length < 2 || !inside(group.at(-1)!)) continue;
        const before: { labels: readonly string[]; ordinal: number }[] = [];
        for (const each of group) {
          const own = this.propertyOrdinal(each) ? [] : labels(each);
          if (!own.length) continue;
          const ordinal = 1 + Math.max(0, ...before.filter((other) => other.labels.some((label) => own.includes(label))).map((other) => other.ordinal));
          before.push({ labels: own, ordinal });
          if (ordinal > 1 && inside(each)) this.nestedOrdinals.set(keyOf(each), `${name}_${ordinal}`);
        }
      }
    }
    return this.nestedOrdinals.get(keyOf(fn));
  }

  /** The named function a node is in, or the module. */
  protected ownerName(node: Ast.Node): string | undefined {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (!this.isFnNode(parent)) continue;
      const name = this.functionName(parent);
      if (name) return name;
    }
    return undefined;
  }

  /** `boundName` of every function literal handed to a call or JSX element, in source order. */
  private boundBases(): ReadonlyMap<string, string> {
    if (this.boundNames) return this.boundNames;
    const names = new Map<string, string>();
    const ordinals = new Map<string, number>();
    this.prepare();
    for (const fn of this.functions) {
      if (!this.isFunctionLiteral(fn)) continue;
      const site = this.callbackSite(fn);
      if (!site) continue;
      const base = `${this.qualifiedName(this.ownerName(fn))}_${graphqlName(site.name ?? this.calleeText(site.node))}`;
      const ordinal = (ordinals.get(base) ?? 0) + 1;
      ordinals.set(base, ordinal);
      names.set(keyOf(fn), ordinal > 1 ? `${base}_${ordinal}` : base);
    }
    return (this.boundNames = names);
  }

  /**
   * For `print --fixture` of a screen: the props the first function of this module named
   * `name` must be given (its first parameter's properties that are not optional), each with
   * its type as written and a value of that type to start from (`''`-like strings, `0`,
   * `false`, a literal's first member, `[]`, `{}` for an object of optional properties,
   * `() => {}`), undefined where there is none to write.
   */
  propsOf(name: string): { name: string; type: string; value?: string }[] {
    const { SymbolFlags } = this.host.backend.sync;
    let fn: FnNode | undefined;
    const visit = (node: Ast.Node): void => {
      if (!fn && this.isFnNode(node) && this.functionName(node) === name) fn = node;
      if (!fn) node.forEachChild(visit);
    };
    visit(this.sourceFile);
    const parameter = fn?.parameters[0];
    if (!parameter) return [];
    const type = this.checker.getNonNullableType(this.typeAt(parameter));
    const properties = this.checker.getPropertiesOfType(type).filter((property) => !(property.flags & SymbolFlags.Optional) && property.name !== 'children' && property.name !== 'key');
    if (!properties.length || properties.length > 32) return [];
    const types = this.facts.typesOfSymbols(properties);
    return properties.map((property, index) => {
      const value = this.valueOfType(types[index]!, property.name);
      return { name: property.name, type: this.checker.typeToString(types[index]!), ...(value !== undefined ? { value } : {}) };
    });
  }

  /** A value of a type, to start a test from (see `propsOf`). */
  private valueOfType(type: Sync.Type, name: string, depth = 0): string | undefined {
    const { TypeFlags, SignatureKind, SymbolFlags } = this.host.backend.sync;
    if (depth > 4) return undefined;
    if (type.flags & TypeFlags.StringLiteral) return JSON.stringify((type as Sync.StringLiteralType).value).replace(/^"|"$/g, "'");
    if (type.flags & TypeFlags.NumberLiteral) return String((type as Sync.NumberLiteralType).value);
    if (type.flags & TypeFlags.BooleanLiteral) return this.checker.typeToString(type);
    if (type.flags & TypeFlags.String) return `'${name}'`;
    if (type.flags & TypeFlags.Number) return '0';
    if (type.flags & TypeFlags.Boolean) return 'false';
    if (type.flags & (TypeFlags.Null | TypeFlags.Undefined)) return this.checker.typeToString(type);
    if (type.flags & TypeFlags.Union) {
      const members = (type as Sync.UnionOrIntersectionType).getTypes();
      const present = members.filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined)));
      for (const member of present.length ? present : members) {
        const value = this.valueOfType(member, name, depth + 1);
        if (value !== undefined) return value;
      }
      return undefined;
    }
    if (!(type.flags & TypeFlags.Object)) return undefined;
    if (this.checker.getSignaturesOfType(type, SignatureKind.Call).length) return '() => {}';
    if (this.facts.isArray(type) || this.checker.isTupleType(type)) return '[]';
    const properties = this.checker.getPropertiesOfType(type);
    return properties.every((property) => property.flags & SymbolFlags.Optional) ? '{}' : undefined;
  }

  /**
   * For `print --fixture` of a screen: the operations started in the functions of this
   * module named `name`, and the functions and definitions they render or call (JSX tags,
   * callees, and what calls are given: `startQuery(todo, id)`), by the module and name
   * that declares them, to follow in turn. Undefined when no function has that name.
   */
  screenOf(name: string): { operations: OperationIR[]; references: { file: string; name: string; definition: boolean }[] } | undefined {
    const k = this.kind;
    const fns: FnNode[] = [];
    const visit = (node: Ast.Node): void => {
      if (this.isFnNode(node) && this.functionName(node) === name) fns.push(node);
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    if (!fns.length) return undefined;
    const operations = this.operations.filter((operation) => fns.some((fn) => operation.start >= fn.pos && operation.end <= fn.end));
    const references = new Map<string, { file: string; name: string; definition: boolean }>();
    const follow = (identifier: Ast.Node) => {
      const declaration = this.declarationOf(identifier);
      if (!declaration) return;
      const file = declaration.getSourceFile().fileName;
      let target: Ast.Node | undefined = declaration;
      if (declaration.kind === k.VariableDeclaration) {
        let init = (declaration as Ast.VariableDeclaration).initializer;
        while (init && this.isWrapper(init)) init = (init as Ast.ParenthesizedExpression).expression;
        const variable = this.nameOfProperty((declaration as Ast.VariableDeclaration).name);
        if (!init || !variable) return;
        if (init.kind === k.CallExpression) {
          const callee = this.skipOuter((init as Ast.CallExpression).expression);
          const calleeName = callee.kind === k.Identifier ? (callee as Ast.Identifier).text : callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : '';
          // A definition: its operation. A wrapper (`memo(() => ...)`): the component it wraps.
          if (calleeName === DEFINE_QUERY || calleeName === DEFINE_PAGES) return void references.set(`${file}#${variable}#d`, { file, name: variable, definition: true });
          target = (init as Ast.CallExpression).arguments.find((argument) => this.isFnNode(this.skipOuter(argument)));
          if (target) return void references.set(`${file}#${variable}`, { file, name: variable, definition: false });
          return;
        }
        target = this.isFnNode(init) ? init : undefined;
        if (target) references.set(`${file}#${variable}`, { file, name: variable, definition: false });
        return;
      }
      if (this.isFnNode(declaration)) {
        const fnName = this.functionName(declaration);
        if (fnName) references.set(`${file}#${fnName}`, { file, name: fnName, definition: false });
      }
    };
    const walk = (node: Ast.Node): void => {
      if (node.kind === k.JsxSelfClosingElement || node.kind === k.JsxOpeningElement) {
        const tag = (node as Ast.JsxOpeningElement).tagName;
        if (tag.kind === k.Identifier && /^[A-Z]/.test((tag as Ast.Identifier).text)) follow(tag);
      } else if (node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const callee = this.skipOuter(call.expression);
        if (callee.kind === k.Identifier) follow(callee);
        for (const argument of call.arguments) if (this.skipOuter(argument).kind === k.Identifier) follow(this.skipOuter(argument));
      }
      node.forEachChild(walk);
    };
    for (const fn of fns) if (fn.body) walk(fn.body);
    return { operations, references: [...references.values()] };
  }

  /**
   * What `tactiql print --fields` says of the read at an offset: the function it is written
   * in, and a guard around it that its query cannot compute where it starts, so the field
   * is fetched whatever the guard says (`conditionOf` drops it for an operation, `guardOf`
   * for a fragment), with why. Asks only; records nothing.
   */
  /**
   * The named functions around an offset, outermost first (`['TodoItem', 'onToggle']`): a
   * place in the module that moves only when the code there moves to another function, as
   * a line number moves with every line added above it. A function without a name (an
   * inline callback) adds nothing; one named as the function around it (`memo(function
   * TodoItem ...)` in `const TodoItem`) is named once.
   */
  enclosingFunctions(offset: number): string[] {
    let deepest: Ast.Node | undefined;
    const find = (node: Ast.Node): void => {
      if (offset < node.pos || offset >= node.end) return;
      deepest = node;
      node.forEachChild(find);
    };
    find(this.sourceFile);
    const names: string[] = [];
    for (let node = deepest; node; node = node.parent) {
      if (!this.isFnNode(node)) continue;
      const name = this.functionName(node);
      if (name && names[0] !== name) names.unshift(name);
    }
    return names;
  }

  readContext(offset: number, arguments_ = false): GuardContext {
    const read = this.readAt(offset);
    if (!read) return { function: undefined, guards: [] };
    const access = this.nodeAt(read.start, read.end);
    if (!access) return { function: undefined, guards: [] };
    return this.guardContext(access, read.lands.map((land) => land.root), arguments_);
  }

  /**
   * The guards around the place a root spreads a fragment (`open && <Details todo={todo} />`,
   * a hook or function given the data), as `readContext` says them of a read: what is in
   * them is selected whatever they say, unless the document keeps them. A guard that is a
   * parameter of a fragment's function is in the list with `argument` (the fragment keeps it
   * as an argument; whether an operation does depends on what its caller passes).
   */
  siteContext(root: RootIR, start: number, end: number): GuardContext {
    const site = this.nodeAt(start, end);
    if (!site) return { function: undefined, guards: [] };
    return this.guardContext(site, [root], true);
  }

  /**
   * Why a guard (or a value passed for one) cannot be computed where a query starts: `query
   * data`, a local declared after the call that starts it, `a call`, a fragment's own state
   * (`start` undefined: in a fragment's function, where nothing is computed before).
   */
  /**
   * A literal, or a module-level `const` (or a member of one, `SETTINGS.detailed`) of this module that
   * nothing assigns: a guard on it is the same in every query, never a guard the query drops.
   */
  private moduleConstant(node: Ast.Node): boolean {
    const k = this.kind;
    node = this.skipOuter(node);
    if (node.kind === k.StringLiteral || node.kind === k.NumericLiteral || node.kind === k.TrueKeyword || node.kind === k.FalseKeyword ||
        node.kind === k.NullKeyword || node.kind === k.NoSubstitutionTemplateLiteral) return true;
    while (node.kind === k.PropertyAccessExpression) node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    if (node.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== this.sourceFile) return false;
    const list = declaration.parent;
    if (!list || !(list.flags & this.host.backend.ast.NodeFlags.Const) || list.parent?.parent?.kind !== k.SourceFile) return false;
    // An object it holds that a write may change (`SETTINGS.detailed = false`) is not constant.
    const name = (declaration as Ast.VariableDeclaration).name;
    if (name.kind !== k.Identifier) return false;
    const text = (name as Ast.Identifier).text.replace(/\$/g, '\\$');
    return !new RegExp(`\\b${text}(\\.[\\w$]+)+\\s*(=[^=]|\\+\\+|--|[-+*/%&|^]=)`).test(this.sourceFile.text);
  }

  private guardReason(guard: Ast.Node, scope: Ast.Node | undefined, start: number | undefined): string {
    const k = this.kind;
    let data = false;
    let call = false;
    let late: Ast.Node | undefined;
    const followed = new Set<Ast.Node>();
    const visit = (node: Ast.Node) => {
      if (this.readAt(node.getStart(this.sourceFile))) data = true;
      if (node.kind === k.CallExpression || node.kind === k.NewExpression) call = true;
      if (node.kind === k.Identifier) {
        const declaration = this.declarationOf(node);
        // `const open = todo.done`: what it is computed from (query data stays query data, whatever it is named).
        if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer && declaration.getSourceFile() === this.sourceFile &&
            (declaration as Ast.VariableDeclaration).name.kind === k.Identifier && !followed.has(declaration) && followed.size < 8) {
          followed.add(declaration);
          visit((declaration as Ast.VariableDeclaration).initializer!);
        }
        // (A parameter is not state declared later: a definition's argument, an item's index.)
        if (declaration && scope && declaration.kind !== k.Parameter && declaration.getSourceFile() === this.sourceFile && within(declaration, scope) && (start === undefined || declaration.end > start)) {
          late ??= declaration;
        }
      }
      if (!this.isFunctionBoundary(node)) node.forEachChild(visit);
    };
    visit(guard);
    if (data) return 'query data';
    if (late) return start === undefined ? 'local state' : `declared at line ${this.lineOf(late)}, after ${this.startCallee(start)}`;
    if (call) return 'a call';
    return start === undefined ? 'not a parameter or a value every query computes' : 'a value the query cannot compute where it starts';
  }

  /**
   * Why a value a root passes at a range (a fragment's guard argument, `detailed={todo.done}`)
   * cannot be computed where the query starts, as `guardReason` says it.
   */
  passedReason(root: RootIR, start: number, end: number): string | undefined {
    const node = this.nodeAt(start, end);
    if (!node) return undefined;
    if (root.kind === 'operation') {
      const meta = this.operationMeta.get(root);
      return meta ? this.guardReason(node, meta.boundary, meta.callStart) : undefined;
    }
    return this.guardReason(node, this.fragmentFns.get(root), undefined);
  }

  /** The call that starts a query at an offset, as written: `startQuery()`. */
  private startCallee(start: number): string {
    for (const meta of this.operationMeta.values()) if (meta.callStart === start) return `${this.text(meta.call.expression)}()`;
    return 'the query starts';
  }

  /**
   * Where a spread's data is handed over, as a reader would name the place: the JSX element
   * whose attribute it is (its opening tag), the call it is an argument of, or itself.
   */
  handedAt(start: number, end: number): { start: number; end: number } {
    const k = this.kind;
    const node = this.nodeAt(start, end);
    if (!node) return { start, end };
    let up = node.parent;
    while (up && (up.kind === k.ParenthesizedExpression || up.kind === k.AsExpression || up.kind === k.NonNullExpression)) up = up.parent;
    if (up?.kind === k.JsxExpression) up = up.parent;
    if (up?.kind === k.JsxAttribute || up?.kind === k.JsxSpreadAttribute) {
      const element = up.parent?.parent;
      if (element && (element.kind === k.JsxSelfClosingElement || element.kind === k.JsxOpeningElement)) return { start: element.getStart(this.sourceFile), end: element.end };
    }
    if (up?.kind === k.CallExpression && (up as Ast.CallExpression).arguments.some((argument) => this.skipOuter(argument) === this.skipOuter(node))) {
      return { start: up.getStart(this.sourceFile), end: up.end };
    }
    return { start, end };
  }

  /** The outermost node with exactly this range. */
  protected nodeAt(start: number, end: number): Ast.Node | undefined {
    let found: Ast.Node | undefined;
    const find = (node: Ast.Node): void => {
      if (found || start < node.pos || end > node.end) return;
      if (node.getStart(this.sourceFile) === start && node.end === end) {
        found = node;
        return;
      }
      node.forEachChild(find);
    };
    find(this.sourceFile);
    return found;
  }

  private guardContext(access: Ast.Node, roots: readonly RootIR[], arguments_ = false): GuardContext {
    const k = this.kind;
    let fn: FnNode | undefined;
    for (let node = access.parent; node && !fn; node = node.parent) if (this.isFnNode(node)) fn = node;
    const name = fn && this.functionName(fn);
    // The function local state is looked for in: where the walk stops (see below).
    let scope: Ast.Node | undefined = fn;
    // Why a guard cannot be computed where the query starts, as the compiler tells them apart.
    const reason = (guard: Ast.Node, start: number | undefined): string => this.guardReason(guard, scope, start);
    // A guard on whether an object is there, or which type it is, is none the query could
    // have kept: `if (!pokemon) return`, `todo.author && todo.author.name`, and narrowings
    // the document has as a type condition (`result.__typename === 'Todo'`, `'text' in result`).
    const { TypeFlags } = this.host.backend.sync;
    const isObject = (node: Ast.Node) => {
      const type = this.typeAt(this.skipOuter(node));
      const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
      const present = members.filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
      return present.length > 0 && present.every((member) => !!(member.flags & (TypeFlags.Object | TypeFlags.NonPrimitive | TypeFlags.Intersection)));
    };
    const onItself = (guard: Ast.Node): boolean => {
      let test = this.skipOuter(guard);
      while (test.kind === k.PrefixUnaryExpression && (test as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) test = this.skipOuter((test as Ast.PrefixUnaryExpression).operand);
      if (test.kind === k.BinaryExpression) {
        const { left, right, operatorToken } = test as Ast.BinaryExpression;
        if (operatorToken.kind === k.AmpersandAmpersandToken || operatorToken.kind === k.BarBarToken) return onItself(left) && onItself(right);
        if (operatorToken.kind === k.InKeyword || operatorToken.kind === k.InstanceOfKeyword) return true;
        const sides = [this.skipOuter(left), this.skipOuter(right)];
        // A module constant compared (`MODE === 'full'`): the same in every query, nothing to keep.
        if (sides.every((side) => this.moduleConstant(side))) return true;
        if (sides.some((side) => side.kind === k.PropertyAccessExpression && (side as Ast.PropertyAccessExpression).name.text === '__typename')) return true;
        const empty = sides.findIndex((side) => side.kind === k.NullKeyword || (side.kind === k.Identifier && (side as Ast.Identifier).text === 'undefined'));
        return empty >= 0 && isObject(sides[1 - empty]!);
      }
      // A type predicate (`isUser(result)`): the document's type condition (`... on User`).
      if (test.kind === k.CallExpression) {
        const signature = this.signatureOf(test as Ast.CallExpression);
        const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration?.resolve() as Ast.SignatureDeclaration | undefined;
        if (declaration?.type?.kind === k.TypePredicate) return true;
      }
      // A module constant (`SETTINGS.detailed`): the same in every query, nothing to keep.
      if (this.moduleConstant(test)) return true;
      return (test.kind === k.Identifier || test.kind === k.PropertyAccessExpression || test.kind === k.ElementAccessExpression) && isObject(test);
    };
    // Where the walk stops: the function that starts the query (or a definition's or page's
    // callback), or the fragment's function; the guards the compiler keeps by its own rules
    // (hoisted for an operation, a parameter or computed value for a fragment) are left out.
    const stops: Ast.Node[] = [];
    const kept: Ast.Node[] = [];
    const owners: FnNode[] = [];
    let start: number | undefined;
    let guarded = false;
    for (const root of roots) {
      if (root.kind === 'operation') {
        const meta = this.operationMeta.get(root);
        if (root.operation !== 'query' || !meta) continue;
        guarded = true;
        start ??= meta.callStart;
        for (const stop of [meta.boundary, meta.pages?.page]) if (stop) stops.push(stop);
        for (const hoisted of this.guardsOnPath(access, root, false)?.hoisted ?? []) kept.push(hoisted.expression);
        continue;
      }
      // What a definition's result is read for where it is fetched (`api.fetch(definition)`): the definition decides
      // none of the guards there, and the walk stops at the function that fetches it, as at a query's start.
      const reader = this.definitionConsumers.has(root) ? this.readerStarts.get(root)?.node : undefined;
      if (reader) {
        let fetcher: Ast.Node | undefined = reader.parent;
        while (fetcher && !this.isFnNode(fetcher)) fetcher = fetcher.parent;
        if (!fetcher) continue;
        guarded = true;
        start ??= reader.getStart(this.sourceFile);
        stops.push(fetcher);
        continue;
      }
      const owner = this.fragmentFns.get(root);
      if (!owner) continue;
      guarded = true;
      stops.push(owner);
      owners.push(owner);
    }
    // A feed's next function decides the page parameter from the page it was given: its
    // reads are the feed's own, and so are its guards (`hasNextPage ? endCursor : null`).
    for (const meta of this.operationMeta.values()) if (meta.pages?.next && within(access, meta.pages.next)) guarded = false;
    if (!guarded) return { function: name, guards: [] };
    scope = stops.find((stop) => within(access!, stop)) ?? fn;
    // A function on the way that is neither an array callback nor where the walk stops runs
    // apart from the query: a handler, a helper, a computed. How the entry names it.
    const nested = (node: Ast.Node) => this.isFunctionBoundary(node) && !this.isArrayCallback(node) && !stops.some((stop) => same(stop, node));
    const label = (fnNode: Ast.Node): string => {
      let up = fnNode.parent;
      while (up && (up.kind === k.ParenthesizedExpression || up.kind === k.AsExpression)) up = up.parent;
      if (up?.kind === k.JsxExpression && up.parent?.kind === k.JsxAttribute) return this.text((up.parent as Ast.JsxAttribute).name);
      if (up?.kind === k.CallExpression && (up as Ast.CallExpression).arguments.some((argument) => same(this.skipOuter(argument), fnNode))) {
        return `the function passed to ${this.text((up as Ast.CallExpression).expression)}()`;
      }
      const own = this.isFnNode(fnNode) ? this.functionName(fnNode as FnNode) : undefined;
      return own ? `${own}()` : 'a callback';
    };
    const guards: GuardContext['guards'][number][] = [];
    let readIn: Ast.Node | undefined;
    const add = (guard: Ast.Node, positive: boolean, at: Ast.Node, switched = false, exit = false): void => {
      // `user && user.handle === 'ada'` holding is each part holding: the test of whether the object is there is none.
      const inner = this.skipOuter(guard);
      if (inner.kind === k.BinaryExpression) {
        const operator = (inner as Ast.BinaryExpression).operatorToken.kind;
        if (operator === (positive ? k.AmpersandAmpersandToken : k.BarBarToken)) {
          add((inner as Ast.BinaryExpression).left, positive, at, false, exit);
          add((inner as Ast.BinaryExpression).right, positive, at, false, exit);
          return;
        }
      }
      if (onItself(guard)) return;
      const range = { start: guard.getStart(this.sourceFile), end: guard.end };
      if (kept.some((expression) => expression.getStart(this.sourceFile) >= range.start && expression.end <= range.end)) return;
      let around: Ast.Node | undefined;
      for (let node = at.parent; node && !stops.some((stop) => same(stop, node)); node = node.parent) if (!around && nested(node)) around = node;
      if (!around && !readIn) {
        // In a fragment's own function, a parameter or a value every query computes is kept (see `guardOf`).
        let test = this.skipOuter(guard);
        while (test.kind === k.PrefixUnaryExpression && (test as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) test = this.skipOuter((test as Ast.PrefixUnaryExpression).operand);
        const owner = owners.find((each) => within(at, each));
        if (owner && test.kind !== k.BinaryExpression && this.ambientOf(test)) return;
        const slot = owner && test.kind !== k.BinaryExpression ? this.slotOf(test, owner) : undefined;
        if (slot) {
          if (arguments_) guards.push({ ...range, text: this.text(guard), why: 'an argument of the fragment', positive, argument: true });
          return;
        }
      }
      let why = around ? `in ${label(around)}` : readIn ? `the read is in ${label(readIn)}` : reason(guard, owners.some((each) => within(at, each)) ? undefined : start);
      // A switch on a value the query could compute: the query keeps an `if` or `?:`, not a `case`.
      if (switched && (why === 'a value the query cannot compute where it starts' || why === 'not a parameter or a value every query computes')) why = 'tested by a switch case';
      guards.push({ ...range, text: this.text(guard), why, positive, ...(exit ? { exit: true as const } : {}) });
    };
    // `(cond ? f : undefined)?.(x)`, `(cond ? todo : null)?.text`: what is reached only while `cond` holds (or does not).
    const optional = (node: Ast.Node): void => {
      if (node.kind !== k.CallExpression && node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return;
      if (!(node as Ast.CallExpression).questionDotToken) return;
      const callee = this.skipOuter((node as Ast.CallExpression).expression);
      if (callee.kind !== k.ConditionalExpression) return;
      const { condition, whenTrue, whenFalse } = callee as Ast.ConditionalExpression;
      const nullish = (branch: Ast.Node) => {
        const inner = this.skipOuter(branch);
        return inner.kind === k.NullKeyword || (inner.kind === k.Identifier && (inner as Ast.Identifier).text === 'undefined') || inner.kind === k.VoidExpression;
      };
      if (nullish(whenFalse) && !nullish(whenTrue)) add(condition, true, node);
      else if (nullish(whenTrue) && !nullish(whenFalse)) add(condition, false, node);
    };
    optional(access);
    if (access.parent && same((access.parent as Ast.PropertyAccessExpression).name ?? access.parent, access)) optional(access.parent);
    let child: Ast.Node = access;
    for (let node = access.parent; node && !stops.some((stop) => same(stop, node)); child = node, node = node.parent) {
      if (nested(node)) {
        readIn ??= node;
        continue;
      }
      // The item of `list.filter((item) => item.done).map((item) => ...)`: only those the filter keeps.
      if (this.isFunctionLiteral(node) && this.isArrayCallback(node)) {
        let receiver = this.calleeMember((node.parent as Ast.CallExpression).expression)?.receiver;
        while (receiver && receiver.kind === k.CallExpression) {
          const filter = receiver as Ast.CallExpression;
          const member = this.calleeMember(filter.expression);
          if (member?.name !== 'filter') break;
          const predicate = filter.arguments[0] && this.skipOuter(filter.arguments[0]);
          const body = predicate && this.isFunctionLiteral(predicate) ? (predicate as Ast.ArrowFunction).body : undefined;
          if (body && body.kind !== k.Block) add(body, true, node);
          receiver = member.receiver;
        }
        continue;
      }
      if (node.kind === k.CallExpression && (node as Ast.CallExpression).arguments.some((argument) => same(argument, child))) optional(node);
      if (node.kind === k.CaseClause || node.kind === k.DefaultClause) {
        // A clause of `switch (todo.status)`: only for its case (a default: for none of the others).
        const statement = node.parent?.parent;
        // (`switch (node.__typename)` narrows: a type condition of the document, no guard.)
        const discriminant = statement?.kind === k.SwitchStatement ? this.skipOuter((statement as Ast.SwitchStatement).expression) : undefined;
        const narrows = discriminant?.kind === k.PropertyAccessExpression && (discriminant as Ast.PropertyAccessExpression).name.text === '__typename';
        if (discriminant && !narrows) add((statement as Ast.SwitchStatement).expression, node.kind === k.CaseClause, node, true);
        continue;
      }
      if (node.kind === k.IfStatement) {
        const statement = node as Ast.IfStatement;
        if (same(child, statement.thenStatement)) add(statement.expression, true, node);
        else if (same(child, statement.elseStatement)) add(statement.expression, false, node);
      } else if (node.kind === k.ConditionalExpression) {
        const conditional = node as Ast.ConditionalExpression;
        if (same(child, conditional.whenTrue)) add(conditional.condition, true, node);
        else if (same(child, conditional.whenFalse)) add(conditional.condition, false, node);
      } else if (node.kind === k.BinaryExpression && same(child, (node as Ast.BinaryExpression).right)) {
        const operator = (node as Ast.BinaryExpression).operatorToken.kind;
        if (operator === k.AmpersandAmpersandToken || operator === k.BarBarToken) add((node as Ast.BinaryExpression).left, operator === k.AmpersandAmpersandToken, node);
      } else if (node.kind === k.Block || node.kind === k.SourceFile) {
        // `if (!user) return null;` before the read guards it too.
        for (const statement of (node as Ast.Block).statements) {
          if (same(statement, child)) break;
          const conditional = statement as Ast.IfStatement;
          if (statement.kind === k.IfStatement && !conditional.elseStatement && this.exits(conditional.thenStatement)) add(conditional.expression, false, statement, false, true);
        }
      }
    }
    return { function: name, guards };
  }

  /**
   * Whether a function's fragment is for a signal of the data (`{ todo }: { todo: ReadonlySignal<Todo | undefined> }`,
   * which reads `todo.value`): its fixture is `signal(mock<Todo>(...))`.
   */
  takesSignal(fragment: FragmentIR): boolean {
    const fn = this.fragmentFns.get(fragment);
    const slot = fn && this.entryOf(fn)?.slots.find((candidate) => candidate.fragment === fragment.name);
    const parameter = slot && fn.parameters[slot.index];
    if (!parameter) return false;
    let type = this.typeAt(parameter);
    for (const name of slot.path) {
      const property = this.facts.propertySymbol(this.checker.getNonNullableType(type), name);
      if (!property) return false;
      type = this.checker.getTypeOfSymbol(property);
    }
    return this.isSignalType(type);
  }

  protected fragmentFor(fn: FnNode, slot: Slot): FragmentIR {
    let fragment = this.fragments.get(slot.fragment);
    if (!fragment) {
      fragment = {
        kind: 'fragment',
        name: slot.fragment,
        on: slot.on,
        file: this.file,
        set: createSelectionSet(slot.on),
        arguments: [],
        start: fn.getStart(this.sourceFile),
        end: fn.end,
      };
      this.fragments.set(slot.fragment, fragment);
      this.fragmentFns.set(fragment, fn);
    }
    return fragment;
  }

  protected slotTarget(param: ParamPath): readonly Target[] {
    const entry = this.entryOf(param.fn);
    const slot = entry?.slots.find(
      (candidate) =>
        candidate.index === param.index &&
        candidate.path.length === param.path.length &&
        candidate.path.every((segment, index) => segment === param.path[index]),
    );
    if (!slot) return EMPTY.targets;
    const fragment = this.fragmentFor(param.fn, slot);
    return [{ set: fragment.set, root: fragment }];
  }
}
