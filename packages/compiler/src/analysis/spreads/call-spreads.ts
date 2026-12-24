/**
 * The fragments a call spreads on what it is given (`spreadsFor`): the inputs of each call and the slots they fill.
 */
import type { CallLike, Input, ParamPath, SinkContext } from '../analysis-types.ts';
import { REPORTED } from '../analyze-tables.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import type { Ast } from '../../checker/backend.ts';
import { ERRORS_OF, IS_REFRESHING, IS_STALE, REFETCH, START_PAGES, START_QUERY } from '../../schema/codegen.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { HandedFunctions } from './handed-functions.ts';

export abstract class CallSpreads extends HandedFunctions {
  /**
   * What a call hands over, by parameter: JSX attributes and children are properties
   * of the props parameter, and object literal arguments are taken apart. The receiver
   * is the object a method is called on.
   */
  protected callInputs(node: CallLike): { inputs: Input[]; receiver: Ast.Node | undefined } {
    const k = this.kind;
    const jsx = !this.isCallLike(node);
    const args: readonly Ast.Node[] = jsx ? [] : (node.arguments ?? []);

    const inputs: Input[] = [];
    if (jsx) {
      for (const attribute of node.attributes.properties) {
        if (attribute.kind === k.JsxSpreadAttribute) {
          inputs.push({ index: 0, name: undefined, expression: (attribute as Ast.JsxSpreadAttribute).expression, spread: true });
          continue;
        }
        const { name, initializer } = attribute as Ast.JsxAttribute;
        if (name.kind !== k.Identifier || (name as Ast.Identifier).text === 'key') continue;
        const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
        if (expression) inputs.push({ index: 0, name: (name as Ast.Identifier).text, expression, spread: false });
      }
      for (const child of this.jsxChildren(node)) inputs.push({ index: 0, name: 'children', expression: child, spread: false });
    } else {
      // A list spread where it can be read hands its items at their places (`sortBy(...[todos, 'text'])`); after one that
      // cannot be read, the places of the arguments are not known, and they keep their own. Only for a package's function:
      // a project's is followed into its rest parameter, and the language's (`list.push(...todos)`) where the list is.
      // (And for a generic function of the project with no rest parameter, whose type parameters take what lands where: see
      // `followGeneric`.)
      // A function of the project too: the items of a list it can read land where they would written out (`show(...args)` of
      // `const args = [todo] as const` is `show(todo)`), and one it cannot read is said in `unreadSpreads`.
      const spreads = args.some((arg) => arg.kind === k.SpreadElement);
      const generic = spreads && !this.packageCode(node) && (this.genericWithoutRest(node as Ast.CallExpression) || this.spreadsIntoGenericRest(node as Ast.CallExpression));
      const readsSpreads = spreads && (generic || this.packageCode(node) || !this.isExternalCallLike(node));
      let shift = 0;
      const items: { arg: Ast.Node; index: number }[] = [];
      args.forEach((arg, at) => {
        if (arg.kind !== k.SpreadElement) {
          items.push({ arg, index: at + shift });
          return;
        }
        const spread = readsSpreads ? this.spreadItems((arg as Ast.SpreadElement).expression) : undefined;
        if (!spread) {
          // (A generic function of the project given a spread it cannot read: the spread itself, said in `followGeneric`.)
          if (generic) items.push({ arg: (arg as Ast.SpreadElement).expression, index: at + shift });
          shift = 0;
          return;
        }
        spread.forEach((item, offset) => items.push({ arg: item, index: at + shift + offset }));
        shift += spread.length - 1;
      });
      items.forEach(({ arg, index }) => {
        if (this.isFunctionLiteral(arg)) return;
        const literal = this.skipOuter(arg);
        if (literal.kind !== k.ObjectLiteralExpression) {
          inputs.push({ index, name: undefined, expression: arg, spread: false });
          return;
        }
        for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.SpreadAssignment) {
            inputs.push({ index, name: undefined, expression: (property as Ast.SpreadAssignment).expression, spread: true });
            continue;
          }
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          let value: Ast.Node | undefined;
          if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
          else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
          if (name !== undefined && value) inputs.push({ index, name, expression: value, spread: false });
        }
      });
    }

    let receiver: Ast.Node | undefined;
    if (!jsx) {
      receiver = this.calleeMember(node.expression)?.receiver;
    }
    return { inputs, receiver };
  }

  /** Ask for the locations the module will check before following any one read.
   * A callback inside an argument, for example, is visited by spreadsByReference
   * before sinkFlows gets to the same value. */
  protected prefetchLocations({ calls, tags, casts, accesses }: NonNullable<ModuleAnalysis['collected']>, flows: readonly Ast.Node[]): void {
    try {
      const k = this.kind;
      const locations = new Set(flows);
      // mayHoldSchema looks through wrappers. A cast or non-null assertion
      // and its operand can have different types. Ask for each at its own site.
      for (const flow of flows) if (this.isWrapper(flow)) locations.add(this.skipOuter(flow));
      for (const cast of casts) {
        locations.add(cast);
        locations.add((cast as Ast.AsExpression).expression);
      }
      for (const access of accesses) {
        if (access.kind !== k.ElementAccessExpression) continue;
        const key = (access as Ast.ElementAccessExpression).argumentExpression;
        if (this.literalKey(key) === undefined) locations.add(key);
      }
      const inputs: Ast.Node[] = [];
      for (const node of calls) {
        const { inputs: parts, receiver } = this.callInputs(node);
        for (const input of parts) inputs.push(input.expression);
        if (receiver) inputs.push(receiver);
        // callInputs takes object literals apart. bindCallbacks also checks the whole argument.
        if (this.isCallLike(node)) {
          for (const arg of node.arguments ?? []) if (this.skipOuter(arg).kind === k.ObjectLiteralExpression) inputs.push(arg);
          if (node.kind === k.CallExpression) {
            if (node.arguments?.length) locations.add(this.skipOuter(node.expression));
            // ensureConsumers checks the result of every non-operation call.
            if (!this.operationsByCall.get(keyOf(node))) locations.add(node);
          }
        }
      }
      for (const tag of tags) inputs.push(...this.tagInputs(tag));
      for (const input of inputs) locations.add(input);
      this.prefetchTypes([...locations]);
      this.facts.prefetchInputs(inputs.map((node) => this.typeAt(node)));
    } catch {
      // Each analysis still asks for any missing type at the point of use.
    }
  }

  protected tagInputs(node: Ast.TaggedTemplateExpression): Ast.Expression[] {
    return node.template.kind === this.kind.TemplateExpression ? (node.template as Ast.TemplateExpression).templateSpans.map((span) => span.expression) : [];
  }

  protected spreadsFor(node: CallLike): void {
    // The generated entry points take no schema data, except `refetch()`, which only
    // needs to know which query to run again.
    const generated = node.kind === this.kind.CallExpression ? this.generatedEntry(node as Ast.CallExpression) : undefined;
    if (generated === REFETCH || generated === ERRORS_OF || generated === IS_STALE || generated === IS_REFRESHING) return this.checkRefetch(node as Ast.CallExpression, generated);
    if (generated === START_QUERY || generated === START_PAGES) return;
    // A provider of a context that carries schema data: its readers' fragments are spread
    // on its value (see `spreadContextReaders`).
    const provided = this.providerNamed(node);
    if (provided && this.dataContext(provided)) return;
    // A consumer of one: the functions it is given read what the context holds.
    if (!this.isCallLike(node) && this.isConsumerElement(node)) {
      const consumed = this.contextReadAt(node)?.context;
      if (consumed) return this.spreadConsumerChild(node, consumed);
    }
    if (node.kind === this.kind.CallExpression && this.bindsData(node as Ast.CallExpression)) return;
    const invoked = node.kind === this.kind.CallExpression ? this.spreadInvoked(node as Ast.CallExpression) : undefined;
    const { inputs, receiver } = this.callInputs(node);
    this.prefetchTypes([...inputs.map((input) => input.expression), ...(receiver ? [receiver] : [])]);
    // A function held in the items of a list written out in the project (`columns.map((column) => column.cell(todo))`): what each reads.
    const registry = this.registryCall(node);
    if (registry) this.spreadRegistry(node as Ast.CallExpression, registry);
    // A callback parameter called with schema data: what the functions bound to it read.
    // (A list written out of objects that may hold some, handed to a package: react-select's groups, `options={[{ label, options: todos }]}`,
    // whose rows `libraryKeys` finds inside.)
    // (Asked only of objects with a member that names a value, `madeAround`: column definitions of literals and functions are not.)
    const listed = (expression: Ast.Node) => {
      const list = this.skipOuter(expression);
      if (list.kind !== this.kind.ArrayLiteralExpression || !(list as Ast.ArrayLiteralExpression).elements
        .some((element) => this.skipOuter(element).kind === this.kind.ObjectLiteralExpression && this.madeAround(element, 0))) return false;
      const type = this.withoutNullish(this.typeAt(expression));
      return this.facts.isList(type) && this.listItemTypes(type).some((item) => this.typeHolds(this.withoutNullish(item))) && this.packageCode(node);
    };
    // (Data typed with some of a schema type's fields that cannot be traced, in a list or object handed to a package, `useReactTable({ data: [todo] })`
    // in a class component: see `untracedProjectionIn`.)
    const handsData = (input: Input) => input.spread || this.carriedAt(input.expression).length > 0 || this.mayHoldSchema(input.expression) ||
      this.looseData(input.expression).length > 0 || listed(input.expression) || (this.packageCode(node) && !!this.untracedProjectionIn(input.expression, 0)) ||
      !!this.memberHandOut(input, node) || (this.packageCode(node) && this.madeHolds(input.expression, node));
    // (A method of a class is whatever the receiver's class or subclass declares, not what a caller passes for a parameter.)
    const byType = !registry && node.kind === this.kind.CallExpression && this.dispatchesByType((node as Ast.CallExpression).expression);
    const slot: { param?: ParamPath; fixed: readonly number[]; tagged?: true } | undefined = invoked ??
      (registry ? { fixed: registry.fixed } : byType ? (inputs.some(handsData) ? this.spreadCallees(node) : undefined)
        : this.callbackSlot(node) ?? (inputs.some(handsData) ? this.spreadCallees(node) : undefined));
    if (slot?.param) this.spreadBinders(node as Ast.CallExpression, slot.param, slot.fixed);
    // Only calls that are handed schema data, or objects that may hold some, can need a fragment.
    // (A JSX element's props, spreads included, are each component's it may render: see `spreadTagged`.)
    const relevant = inputs.filter((input) => !(slot && (!input.spread || slot.tagged) && slot.fixed.includes(input.index)) && handsData(input));
    this.spreadsByReference(node, inputs, receiver);
    if (this.isCallLike(node)) this.looseLiterals(node, inputs, receiver);
    this.passCallbacks(node, inputs, receiver);
    this.bindCallbacks(node, inputs);
    this.returnedToAnything(node, inputs);
    if (node.kind === this.kind.CallExpression) this.followCalledGeneric(node as Ast.CallExpression);
    if (node.kind === this.kind.CallExpression) this.formReturned(node as Ast.CallExpression, inputs);
    if (node.kind === this.kind.CallExpression && receiver) this.genericItemCallbacks(node as Ast.CallExpression, receiver);
    if (node.kind === this.kind.CallExpression) this.unreadArguments(node as Ast.CallExpression);
    if (node.kind === this.kind.CallExpression || node.kind === this.kind.NewExpression) this.unreadSpreads(node as Ast.CallExpression | Ast.NewExpression);
    // Callback arguments and getter properties are left out of the fragment inputs.
    // Their results can still hand query data to a parameter that types it any.
    if (!relevant.length && (this.isCallLike(node) ? !node.arguments?.length || this.isExternalCallLike(node) : !inputs.length || this.isIntrinsicTag(node.tagName))) return;
    // (A call of each function a list or object holds is no call of the one the checker names.)
    const fn = slot && !slot.param ? undefined : this.calleeFunction(node);

    if (relevant.length) {
      const entry = fn && this.host.entryFor(fn);
      const slotAt = (index: number, path: readonly string[]) =>
        entry?.slots.find((slot) => slot.index === index && slot.path.length === path.length && slot.path.every((segment, at) => segment === path[at]));
      const context: SinkContext = { node, fn, entry };
      // A copy of schema data passed where the callee takes the whole parameter (`done({ ...todo, text: 'x' })`
      // for `done(t: Todo)`, see `dataCopyFor`): the other members of that argument are part of the copy.
      const copied = new Set<number>();
      for (const input of relevant) {
        if (!input.spread || copied.has(input.index)) continue;
        const copy = this.dataCopyFor(node, input, slotAt(input.index, []), fn);
        if (!copy) continue;
        copied.add(input.index);
        if (copy !== REPORTED) this.addSpread(copy.targets, copy.slot, entry!, copy.literal, node);
      }
      for (const input of relevant) {
        if (copied.has(input.index)) continue;
        if (input.spread) {
          // Properties written after a spread override what it passes.
          const later = new Set(inputs.slice(inputs.indexOf(input) + 1).filter((other) => other.index === input.index).map((other) => other.name));
          this.spreadPassThrough(input, later, context);
          continue;
        }
        const slot = slotAt(input.index, input.name === undefined ? [] : [input.name]);
        if (slot) {
          this.spreadOn(input.expression, slot, entry!, node);
          continue;
        }
        // An object written there for a parameter that holds the data in a property
        // (`holderText({ value: todo })` with `holder: Holder<Todo>`): the holder's fragment reads what it holds.
        const box = input.name !== undefined && fn ? slotAt(input.index, []) : undefined;
        const parameter = box && fn!.parameters[input.index];
        if (box && parameter && !parameter.dotDotDotToken && !this.facts.direct(this.withoutNullish(this.typeAt(parameter))).length &&
            this.carriedAt(input.expression).length) {
          this.spreadOn(input.expression, box, entry!, node);
          continue;
        }
        // A whole object passed where the callee takes it apart: `f(view)`, `f(props)`.
        if (input.name === undefined && entry?.slots.some((other) => other.index === input.index && other.path.length === 1)) {
          this.spreadPassThrough(input, new Set(), context);
          continue;
        }
        // Passed as a prop typed with some of a schema type's fields, whose object members the callee reads (`<Row todo={todo} />`
        // of `{ todo: Pick<Todo, 'text' | 'author'> }`): the same, one member down (see `projectedSlots`).
        if (input.name !== undefined && entry?.slots.some((other) => other.index === input.index && other.path.length === 2 && other.path[0] === input.name)) {
          this.spreadPassThrough(input, new Set(), context, input.name);
          continue;
        }
        // A fixture of mock() (`mockLive(current, mock<Todo>({ ... }))`) selects nothing wherever it goes.
        if (this.isMockValue(input.expression)) continue;
        // A function that takes no parameter there is not what runs (`useMemo(() => run)` is not
        // `() => run`): what the callee's type says it is called with decides.
        const reaches = !fn || input.index < fn.parameters.length || fn.parameters.some((parameter) => !!parameter.dotDotDotToken);
        this.sinkInput(input, reaches ? context : { node, fn: undefined, entry: undefined });
      }
    }
    if (fn?.body) this.checkErasedArguments(node, fn, inputs);
    else if (node.kind === this.kind.NewExpression) {
      for (const ctor of this.calleeBodies(node as Ast.NewExpression)) {
        if (ctor.body) this.checkErasedArguments(node, ctor, inputs);
      }
    }
  }
}
