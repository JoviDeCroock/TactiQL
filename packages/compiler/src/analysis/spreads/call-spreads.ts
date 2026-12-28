/**
 * The fragments a call spreads on what it is given (`spreadsFor`): the inputs of each call and the slots they fill.
 */
import type { CallLike, FnNode, Input, ParamPath, SinkContext } from '../analysis-types.ts';
import { REPORTED } from '../analyze-tables.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { ERRORS_OF, IS_REFRESHING, IS_STALE, REFETCH, START_PAGES, START_QUERY } from '../../schema/codegen.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { calleeMember, isCallLike, isFunctionLiteral, isWrapper, literalKey, skipOuter } from '../syntax-helpers.ts';
import { jsxChildren } from './held-values.ts';
import { addSpread, madeHolds, packageCode, spreadItems, unreadArguments, unreadSpreads } from './returned-items.ts';
import { genericItemCallbacks, genericWithoutRest, spreadsIntoGenericRest } from '../packages/keyed-callbacks.ts';
import { isExternalCallLike } from '../owners/callbacks-given.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { prefetchTypes, typeAt } from '../checker-access.ts';
import { generatedEntry } from '../operations/executor-calls.ts';
import { checkRefetch } from './refetch-calls.ts';
import { contextReadAt, dataContext, providerNamed } from '../contexts/context-shapes.ts';
import { isConsumerElement, spreadConsumerChild } from '../contexts/context-readers.ts';
import { bindsData, checkErasedArguments } from './tag-spreads.ts';
import { functionsHeld, mayBeProjectFunction, spreadInvoked } from '../callbacks/function-values.ts';
import { registryCall, spreadRegistry } from '../callbacks/parameter-paths.ts';
import { madeAround } from '../resolution/lost-reads.ts';
import { dataCopyFor, expectedAt, withoutNullish } from '../callbacks/expected-types.ts';
import { listItemTypes } from '../packages/row-types.ts';
import { typeHolds } from '../returns/summaries.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { mayHoldSchema, spreadOn, spreadPassThrough } from '../callbacks/passed-through.ts';
import { looseData } from '../packages/loose-places.ts';
import { sink, untracedProjectionIn } from '../packages/sinks.ts';
import { isLoose } from '../packages/selected-types.ts';
import { followCalledGeneric, memberHandOut } from '../packages/generic-calls.ts';
import { dispatchesByType } from '../callbacks/member-writes.ts';
import { spreadCallees } from '../callbacks/called-values.ts';
import { bindCallbacks, callbackSlot, passCallbacks, spreadBinders } from '../callbacks/bound-callbacks.ts';
import { spreadsByReference } from './handed-functions.ts';
import { followHolder } from '../packages/loose-holders.ts';
import { looseLiterals } from '../packages/loose-uses.ts';
import { returnedToAnything } from '../packages/unnamed-fields.ts';
import { formReturned } from '../packages/form-values.ts';
import { dataReach } from '../positions/data-reach.ts';
import { isIntrinsicTag } from '../positions/untyped-calls.ts';
import { calleeFunction } from './actions.ts';
import { isMockValue } from '../resolution/written-objects.ts';
import { sinkInput } from '../callbacks/call-inputs.ts';
import { calleeBodies } from '../fragment-arguments.ts';

/**
 * What a call hands over, by parameter: JSX attributes and children are properties
 * of the props parameter, and object literal arguments are taken apart. The receiver
 * is the object a method is called on.
 */
export function callInputs(mod: ModuleAnalysis, node: CallLike): { inputs: Input[]; receiver: Ast.Node | undefined } {
  const k = mod.kind;
  const jsx = !isCallLike(mod, node);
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
    for (const child of jsxChildren(mod, node)) inputs.push({ index: 0, name: 'children', expression: child, spread: false });
  } else {
    // The items of a list spread where it can be read land at their places, as if written out, for a package's function
    // (`sortBy(...[todos, 'text'])`) and a project's (`show(...args)` of `const args = [todo] as const` is `show(todo)`);
    // for the language's (`list.push(...todos)`) the list is followed where it is. After one that cannot be read, which
    // `followGeneric` or `unreadSpreads` says, the places of the arguments are not known, and they keep their own.
    const spreads = args.some((arg) => arg.kind === k.SpreadElement);
    const generic = spreads && !packageCode(mod, node) && (genericWithoutRest(mod, node as Ast.CallExpression) || spreadsIntoGenericRest(mod, node as Ast.CallExpression));
    const readsSpreads = spreads && (generic || packageCode(mod, node) || !isExternalCallLike(mod, node));
    let shift = 0;
    const items: { arg: Ast.Node; index: number }[] = [];
    args.forEach((arg, at) => {
      if (arg.kind !== k.SpreadElement) {
        items.push({ arg, index: at + shift });
        return;
      }
      const spread = readsSpreads ? spreadItems(mod, (arg as Ast.SpreadElement).expression) : undefined;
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
      if (isFunctionLiteral(mod, arg)) return;
      const literal = skipOuter(mod, arg);
      if (literal.kind !== k.ObjectLiteralExpression) {
        inputs.push({ index, name: undefined, expression: arg, spread: false });
        return;
      }
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) {
          inputs.push({ index, name: undefined, expression: (property as Ast.SpreadAssignment).expression, spread: true });
          continue;
        }
        const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
        let value: Ast.Node | undefined;
        if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
        else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
        if (name !== undefined && value) inputs.push({ index, name, expression: value, spread: false });
      }
    });
  }

  const receiver = jsx ? undefined : calleeMember(mod, node.expression)?.receiver;
  return { inputs, receiver };
}

/** Ask for the locations the module will check before following any one read.
 * A callback inside an argument, for example, is visited by spreadsByReference
 * before sinkFlows gets to the same value. */
export function prefetchLocations(mod: ModuleAnalysis, { calls, tags, casts, accesses }: NonNullable<ModuleAnalysis['collected']>, flows: readonly Ast.Node[]): void {
  try {
    const k = mod.kind;
    const locations = new Set(flows);
    // mayHoldSchema looks through wrappers. A cast or non-null assertion
    // and its operand can have different types. Ask for each at its own site.
    for (const flow of flows) if (isWrapper(mod, flow)) locations.add(skipOuter(mod, flow));
    for (const cast of casts) {
      locations.add(cast);
      locations.add((cast as Ast.AsExpression).expression);
    }
    for (const access of accesses) {
      if (access.kind !== k.ElementAccessExpression) continue;
      const key = (access as Ast.ElementAccessExpression).argumentExpression;
      if (literalKey(mod, key) === undefined) locations.add(key);
    }
    const inputs: Ast.Node[] = [];
    for (const node of calls) {
      const { inputs: parts, receiver } = callInputs(mod, node);
      for (const input of parts) inputs.push(input.expression);
      if (receiver) inputs.push(receiver);
      // callInputs takes object literals apart. bindCallbacks also checks the whole argument.
      if (isCallLike(mod, node)) {
        for (const arg of node.arguments ?? []) if (skipOuter(mod, arg).kind === k.ObjectLiteralExpression) inputs.push(arg);
        if (node.kind === k.CallExpression) {
          if (node.arguments?.length) locations.add(skipOuter(mod, node.expression));
          // ensureConsumers checks the result of every non-operation call.
          if (!mod.operationsByCall.get(keyOf(node))) locations.add(node);
        }
      }
    }
    for (const tag of tags) inputs.push(...tagInputs(mod, tag));
    for (const input of inputs) locations.add(input);
    prefetchTypes(mod, [...locations]);
    mod.facts.prefetchInputs(inputs.map((node) => typeAt(mod, node)));
  } catch {
    // Each analysis still asks for any missing type at the point of use.
  }
}

export function tagInputs(mod: ModuleAnalysis, node: Ast.TaggedTemplateExpression): Ast.Expression[] {
  return node.template.kind === mod.kind.TemplateExpression ? (node.template as Ast.TemplateExpression).templateSpans.map((span) => span.expression) : [];
}

export function spreadsFor(mod: ModuleAnalysis, node: CallLike): void {
  // The generated entry points take no schema data, except `refetch()`, which only
  // needs to know which query to run again.
  const generated = node.kind === mod.kind.CallExpression ? generatedEntry(mod, node as Ast.CallExpression) : undefined;
  if (generated === REFETCH || generated === ERRORS_OF || generated === IS_STALE || generated === IS_REFRESHING) return checkRefetch(mod, node as Ast.CallExpression, generated);
  if (generated === START_QUERY || generated === START_PAGES) return;
  // A provider of a context that carries schema data: its readers' fragments are spread
  // on its value (see `spreadContextReaders`).
  const provided = providerNamed(mod, node);
  if (provided && dataContext(mod, provided)) return;
  // A consumer of one: the functions it is given read what the context holds.
  if (!isCallLike(mod, node) && isConsumerElement(mod, node)) {
    const consumed = contextReadAt(mod, node)?.context;
    if (consumed) return spreadConsumerChild(mod, node, consumed);
  }
  if (node.kind === mod.kind.CallExpression && bindsData(mod, node as Ast.CallExpression)) return;
  const invoked = node.kind === mod.kind.CallExpression ? spreadInvoked(mod, node as Ast.CallExpression) : undefined;
  const { inputs, receiver } = callInputs(mod, node);
  prefetchTypes(mod, [...inputs.map((input) => input.expression), ...(receiver ? [receiver] : [])]);
  // A function held in the items of a list written out in the project (`columns.map((column) => column.cell(todo))`): what each reads.
  const registry = registryCall(mod, node);
  if (registry) spreadRegistry(mod, node as Ast.CallExpression, registry);
  // A callback parameter called with schema data: what the functions bound to it read.
  // (A list written out of objects that may hold some, handed to a package: react-select's groups, `options={[{ label, options: todos }]}`,
  // whose rows `libraryKeys` finds inside.)
  // (Asked only of objects with a member that names a value, `madeAround`: column definitions of literals and functions are not.)
  const listed = (expression: Ast.Node) => {
    const list = skipOuter(mod, expression);
    if (list.kind !== mod.kind.ArrayLiteralExpression || !(list as Ast.ArrayLiteralExpression).elements
      .some((element) => skipOuter(mod, element).kind === mod.kind.ObjectLiteralExpression && madeAround(mod, element, 0))) return false;
    const type = withoutNullish(mod, typeAt(mod, expression));
    return mod.facts.isList(type) && listItemTypes(mod, type).some((item) => typeHolds(mod, withoutNullish(mod, item))) && packageCode(mod, node);
  };
  // (Data typed with some of a schema type's fields that cannot be traced, in a list or object handed to a package, `useReactTable({ data: [todo] })`
  // in a class component: see `untracedProjectionIn`.)
  const handsData = (input: Input) => input.spread || carriedAt(mod, input.expression).length > 0 || mayHoldSchema(mod, input.expression) ||
    looseData(mod, input.expression).length > 0 || listed(input.expression) || (packageCode(mod, node) && !!untracedProjectionIn(mod, input.expression, 0)) ||
    !!memberHandOut(mod, input, node) || (packageCode(mod, node) && madeHolds(mod, input.expression, node));
  // (A method of a class is whatever the receiver's class or subclass declares, not what a caller passes for a parameter.)
  const byType = !registry && node.kind === mod.kind.CallExpression && dispatchesByType(mod, (node as Ast.CallExpression).expression);
  const slot: { param?: ParamPath; fixed: readonly number[]; tagged?: true } | undefined = invoked ??
    (registry ? { fixed: registry.fixed } : byType ? (inputs.some(handsData) ? spreadCallees(mod, node) : undefined)
      : callbackSlot(mod, node) ?? (inputs.some(handsData) ? spreadCallees(mod, node) : undefined));
  if (slot?.param) spreadBinders(mod, node as Ast.CallExpression, slot.param, slot.fixed);
  // Only calls that are handed schema data, or objects that may hold some, can need a fragment.
  // (A JSX element's props, spreads included, are each component's it may render: see `spreadTagged`.)
  const relevant = inputs.filter((input) => !(slot && (!input.spread || slot.tagged) && slot.fixed.includes(input.index)) && handsData(input));
  spreadsByReference(mod, node, inputs, receiver);
  if (isCallLike(mod, node)) looseLiterals(mod, node, inputs, receiver);
  passCallbacks(mod, node, inputs, receiver);
  bindCallbacks(mod, node, inputs);
  returnedToAnything(mod, node, inputs);
  if (node.kind === mod.kind.CallExpression) followCalledGeneric(mod, node as Ast.CallExpression);
  if (node.kind === mod.kind.CallExpression) formReturned(mod, node as Ast.CallExpression, inputs);
  if (node.kind === mod.kind.CallExpression && receiver) genericItemCallbacks(mod, node as Ast.CallExpression, receiver);
  if (node.kind === mod.kind.CallExpression) unreadArguments(mod, node as Ast.CallExpression);
  if (node.kind === mod.kind.CallExpression || node.kind === mod.kind.NewExpression) unreadSpreads(mod, node as Ast.CallExpression | Ast.NewExpression);
  // Callback arguments and getter properties are left out of the fragment inputs.
  // Their results can still hand query data to a parameter that types it any.
  if (!relevant.length && (isCallLike(mod, node) ? !node.arguments?.length || isExternalCallLike(mod, node) : !inputs.length || isIntrinsicTag(mod, node.tagName))) return;
  // (A call of each function a list or object holds is no call of the one the checker names.)
  const fn = slot && !slot.param ? undefined : calleeFunction(mod, node);

  // Objects holding data, at places of the project that say nothing of it (`track('opened', { todo })`).
  const held = fn?.body ? inputs.filter((input) => followHolder(mod, input, { node, fn, entry: undefined })) : [];
  if (relevant.length) {
    const entry = fn && mod.host.entryFor(fn);
    const slotAt = (index: number, path: readonly string[]) =>
      entry?.slots.find((slot) => slot.index === index && slot.path.length === path.length && slot.path.every((segment, at) => segment === path[at]));
    const context: SinkContext = { node, fn, entry };
    // A copy of schema data passed where the callee takes the whole parameter (`done({ ...todo, text: 'x' })`
    // for `done(t: Todo)`, see `dataCopyFor`): the other members of that argument are part of the copy.
    const copied = new Set<number>();
    for (const input of relevant) {
      if (!input.spread || copied.has(input.index)) continue;
      const copy = dataCopyFor(mod, node, input, slotAt(input.index, []), fn);
      if (!copy) continue;
      copied.add(input.index);
      if (copy !== REPORTED) addSpread(mod, copy.targets, copy.slot, entry!, copy.literal, node);
    }
    for (const input of relevant) {
      if (copied.has(input.index) || held.includes(input)) continue;
      if (input.spread) {
        // Properties written after a spread override what it passes.
        const later = new Set(inputs.slice(inputs.indexOf(input) + 1).filter((other) => other.index === input.index).map((other) => other.name));
        spreadPassThrough(mod, input, later, context);
        spreadInto(mod, input, later, context);
        continue;
      }
      const slot = slotAt(input.index, input.name === undefined ? [] : [input.name]);
      if (slot) {
        spreadOn(mod, input.expression, slot, entry!, node);
        continue;
      }
      // An object written there for a parameter that holds the data in a property
      // (`holderText({ value: todo })` with `holder: Holder<Todo>`): the holder's fragment reads what it holds.
      const box = input.name !== undefined && fn ? slotAt(input.index, []) : undefined;
      const parameter = box && fn!.parameters[input.index];
      if (box && parameter && !parameter.dotDotDotToken && !mod.facts.direct(withoutNullish(mod, typeAt(mod, parameter))).length &&
          carriedAt(mod, input.expression).length) {
        spreadOn(mod, input.expression, box, entry!, node);
        continue;
      }
      // A whole object passed where the callee takes it apart: `f(view)`, `f(props)`.
      if (input.name === undefined && entry?.slots.some((other) => other.index === input.index && other.path.length === 1)) {
        spreadPassThrough(mod, input, new Set(), context);
        continue;
      }
      // Passed as a prop typed with some of a schema type's fields, whose object members the callee reads (`<Row todo={todo} />`
      // of `{ todo: Pick<Todo, 'text' | 'author'> }`): the same, one member down (see `projectedSlots`).
      if (input.name !== undefined && entry?.slots.some((other) => other.index === input.index && other.path.length === 2 && other.path[0] === input.name)) {
        spreadPassThrough(mod, input, new Set(), context, input.name);
        continue;
      }
      // A fixture of mock() (`mockLive(current, mock<Todo>({ ... }))`) selects nothing wherever it goes.
      if (isMockValue(mod, input.expression)) continue;
      // A function that takes no parameter there is not what runs (`useMemo(() => run)` is not
      // `() => run`): what the callee's type says it is called with decides.
      const reaches = !fn || input.index < fn.parameters.length || fn.parameters.some((parameter) => !!parameter.dotDotDotToken);
      const { handingTo } = mod;
      mod.handingTo = reaches && context.fn ? [context.fn] : [];
      sinkInput(mod, input, reaches ? context : { node, fn: undefined, entry: undefined });
      mod.handingTo = handingTo;
    }
    if (node.kind === mod.kind.CallExpression && !invoked) handPastType(mod, node as Ast.CallExpression, fn, inputs, relevant);
  }
  if (fn?.body) checkErasedArguments(mod, node, fn, inputs);
  else if (node.kind === mod.kind.NewExpression) {
    for (const ctor of calleeBodies(mod, node as Ast.NewExpression)) {
      if (ctor.body) checkErasedArguments(mod, node, ctor, inputs);
    }
  }
}

/** Whether what is spread has nothing of the schema in it, at any depth, nor anything typed so that it may. */
function holdsNothing(mod: ModuleAnalysis, spread: Ast.Node): boolean {
  const type = typeAt(mod, spread);
  return !(type.flags & mod.host.backend.sync.TypeFlags.Any) && dataReach(mod, type) === 'nothing' &&
    !carriedAt(mod, spread).length && !looseData(mod, spread).length;
}

/** Data spread into an argument of a function (`credit({ ...todo })` of `(what: { id: string })`): a copy of it, read past the type as the data itself is (see `widenedTypes`). */
function spreadInto(mod: ModuleAnalysis, input: Input, later: ReadonlySet<string | undefined>, context: SinkContext): void {
  const { fn } = context;
  if (!fn?.body || input.name !== undefined || !mod.facts.direct(withoutNullish(mod, typeAt(mod, input.expression))).length) return;
  const expected = expectedAt(mod, context, input.index, undefined, input.expression);
  if (!expected || isLoose(mod, expected) || mod.facts.carried(expected).length) return;
  const { handingTo } = mod;
  mod.handingTo = [fn];
  sink(mod, input.expression, expected, undefined, new Set([...later].filter((name) => name !== undefined)));
  mod.handingTo = handingTo;
}

/**
 * A call through a function type written apart from its functions (`table.run(todo)` of `{ run: (what: { id: string }) =>
 * string }`): the type says what the call may hand over, not all that a function there reads. TypeScript takes one that
 * names more of it as optional members, or any, and one may cast what it is given. So the data is handed to each function
 * the callee may be as when it is called by name, besides what the type names. (One the compiler cannot find is held to
 * the type. A parameter of a schema type is followed by `spreadCallees`, which says where it cannot.)
 */
function handPastType(mod: ModuleAnalysis, call: Ast.CallExpression, declared: FnNode | undefined, inputs: readonly Input[], relevant: readonly Input[]): void {
  // (`layout({ ...options, rank })`, with nothing of the schema in `options`: no function reads any of it there, so none is searched for.)
  const handed = relevant.filter((input) => !input.spread || !holdsNothing(mod, input.expression));
  if (!handed.length || !mayBeProjectFunction(mod, call.expression)) return;
  const others = functionsHeld(mod, call.expression).filter((fn) => fn.body && !(declared && same(declared, fn)));
  if (!others.length) return;
  const { handingTo } = mod;
  const isAny = (type: Sync.Type | undefined) => !!type && !!(type.flags & mod.host.backend.sync.TypeFlags.Any);
  const typed = handed.map((input) => ({ input, given: input.spread ? undefined : expectedAt(mod, { node: call, fn: undefined, entry: undefined }, input.index, input.name, input.expression) }))
    // (Typed any by the call's own type: said of the call.)
    .filter(({ given }) => !isAny(given));
  for (const fn of others) {
    const context: SinkContext = { node: call, fn, entry: mod.host.entryFor(fn) };
    mod.handingTo = [fn];
    for (const { input, given } of typed) {
      if (input.index >= fn.parameters.length && !fn.parameters.some((parameter) => !!parameter.dotDotDotToken)) continue;
      if (input.spread) {
        const later = new Set(inputs.slice(inputs.indexOf(input) + 1).filter((other) => other.index === input.index).map((other) => other.name));
        spreadPassThrough(mod, input, later, context);
        spreadInto(mod, input, later, context);
        continue;
      }
      // (One that types it any: followed by the names its body reads, as data let out of its type is. The type of the call says what the data is.)
      const parameter = fn.parameters[input.index];
      const loose = parameter && input.name === undefined && isAny(typeAt(mod, parameter));
      if (loose && given && !isLoose(mod, given)) {
        mod.handingAt = input.index;
        sink(mod, input.expression, given, undefined);
        mod.handingAt = undefined;
      } else sinkInput(mod, input, context);
    }
    checkErasedArguments(mod, call, fn, inputs);
  }
  mod.handingTo = handingTo;
}
