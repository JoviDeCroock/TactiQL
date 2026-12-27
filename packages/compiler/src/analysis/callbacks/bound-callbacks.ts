/**
 * Functions handed to code of the project that calls them with schema data (`bindCallbacks`, `callbacksIn`): each is
 * bound to the parameter it is called through, and what it reads is selected on what it is called with.
 */
import type { Member, Passed } from '../analysis-results.ts';
import type { CallLike, FnNode, Input, ParamPath, Value } from '../analysis-types.ts';
import { ANY_MEMBER, CALLS_DEEP, ELEMENT, EMPTY, MAX_CALLBACK_HOPS, PROTOTYPE, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isCallLike, isFnNode, isFunctionLiteral, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { constraintOf, expectedAt, withoutNullish } from './expected-types.ts';
import { isLoose } from '../packages/selected-types.ts';
import { declarationOf, prefetchTypes, primitiveOnly, signatureOf, typeAt } from '../checker-access.ts';
import { hiddenByAny, holderType, memberFunctions, memberImplementations, membersNamed } from './member-writes.ts';
import { addGetterWrites, fixedDataParameters, heldComponents, paramPathOf, pickOf, pickedFromWritten } from './parameter-paths.ts';
import { prepare } from '../module/drive.ts';
import { providerNamed } from '../contexts/context-shapes.ts';
import { isContextCreation } from '../ambient-values.ts';
import { isListValue, memberOf } from '../resolution/member-types.ts';
import { mergeLost, resolve, union } from '../resolution/traced-values.ts';
import { functionsCalled, mayBeProjectFunction, unchangedList } from './function-values.ts';
import { reportUnresolved, spreadEach } from './called-values.ts';
import { sink } from '../packages/sinks.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { typeHolds } from '../returns/summaries.ts';
import { fromReturned } from '../returns/returned-values.ts';
import { calleeText, returnSources } from '../owners/record-slots.ts';
import { compatible } from '../resolution/lost-reads.ts';
import { calleeFunction, functionFromExpression, transparentlyWrapped } from '../spreads/actions.ts';
import { hookName } from '../returns/settled-bindings.ts';
import { untraceable } from '../resolution/untraced-reasons.ts';
import { addSpread } from '../spreads/returned-items.ts';
import { codeLine, foreignText } from '../places/storage.ts';
import { noteGetterReader } from '../positions/erased-types.ts';
import { boundValues, mayBeOtherModule, propertyValues } from '../spreads/held-values.ts';
import { writesThrough } from '../spreads/list-writes.ts';
import { changedAt, pickedValues } from '../spreads/picked-values.ts';
import { callInputs } from '../spreads/call-spreads.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { computedNames } from '../places/passed-arguments.ts';
import { isConstName } from '../bindings/assignments.ts';
import { reassigned } from '../fragment-arguments.ts';
import { lazyComponent } from './loaded-components.ts';
import { madeBy, newOnChain, returnedFunctions } from './returned-functions.ts';

/** Records a module this one passes functions to that it calls with schema data (see `callbackFeeds`). */
function feedCallbacks(mod: ModuleAnalysis, target: FnNode): void {
  const file = target.getSourceFile().fileName;
  mod.feeds.add(file);
  mod.callbackFeeds.add(file);
}

/**
 * For `functionMemberNames`: whether an `Object.assign` whose sources are not written out may copy a function onto its
 * target, by the sources' types (a property or an index typed as a function, or a type that does not say). Schema data
 * gives none of the project's: a field with arguments is read by a call of the runtime's. Any other write under a name
 * the compiler cannot tell may.
 */
function assignGivesFunction(mod: ModuleAnalysis, entry: Member): boolean {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  const call = entry.member;
  if (entry.value || call.kind !== k.CallExpression) return true;
  const callee = skipOuter(mod, (call as Ast.CallExpression).expression);
  if (callee.kind !== k.PropertyAccessExpression || (callee as Ast.PropertyAccessExpression).name.text !== 'assign') return true;
  const mayBeFunction = (type: Sync.Type, depth: number): boolean => {
    const member = withoutNullish(mod, type);
    if (depth > 4 || isLoose(mod, member)) return true;
    if (member.flags & TypeFlags.Union) return (member as Sync.UnionOrIntersectionType).getTypes().some((each) => mayBeFunction(each, depth + 1));
    return mod.facts.callSignaturesOf(member).length > 0 || member.getSymbol()?.name === 'Function';
  };
  const gives = (type: Sync.Type, depth: number): boolean => {
    const source = withoutNullish(mod, type);
    if (depth > 4 || isLoose(mod, source)) return true;
    if (source.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      return (source as Sync.UnionOrIntersectionType).getTypes().some((each) => gives(each, depth + 1));
    }
    if (!(source.flags & TypeFlags.Object)) return false;
    const declarations = source.getSymbol()?.declarations ?? [];
    if (declarations.length && declarations.every((handle) => handle.path === mod.host.generatedPath)) return false;
    if (mod.checker.getIndexInfosOfType(source).some((info) => mayBeFunction(info.valueType, 0))) return true;
    return mod.facts.typesOfSymbols(mod.checker.getPropertiesOfType(source)).some((property) => mayBeFunction(property, 0));
  };
  return (call as Ast.CallExpression).arguments.slice(1).some((source) => source.kind === k.SpreadElement || gives(typeAt(mod, source), 0));
}

/**
 * The names of the members this module writes (see `membersNamed`) that may hold a
 * function: a call of a member of that name elsewhere may run it (`memberImplementations`),
 * in a module that need not import this one. For questions about one part of the project
 * (see scope.ts).
 */
export function functionMemberNames(mod: ModuleAnalysis): string[] {
  membersNamed(mod, '');
  const entries = [...mod.members!.values()].flat();
  prefetchTypes(mod, entries.flatMap((entry) => (entry.value ? [entry.value] : [])));
  const names = new Set<string>();
  const holds = (entry: Member) => {
    const found = memberFunctions(mod, entry);
    return found.fns.length > 0 || found.params.length > 0 || !!found.unknown;
  };
  for (const [name, list] of mod.members!) {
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
      if (entry.local?.() || (name === ANY_MEMBER && (!holds(entry) || !assignGivesFunction(mod, entry)))) continue;
      // The object's type, the prototype's, and the object as the built-in returns it (`Object.assign({}, props)`:
      // `{} & typeof props`; `Object.setPrototypeOf` returns `any`, which says nothing).
      const types = [holderType(mod, entry), ...(name === PROTOTYPE && entry.value ? [withoutNullish(mod, typeAt(mod, entry.value))] : [])];
      const returned = name === ANY_MEMBER && entry.member.kind === mod.kind.CallExpression ? withoutNullish(mod, typeAt(mod, entry.member)) : undefined;
      const propertyNames = (type: Sync.Type | undefined) => (type && !isLoose(mod, type) ? mod.checker.getPropertiesOfType(type).map((property) => property.name) : []);
      const named = [...types, returned].flatMap(propertyNames);
      if (!named.length || types.some((type) => type && isLoose(mod, type))) names.add(name);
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
export function providedFunctionContexts(mod: ModuleAnalysis): Ast.VariableDeclaration[] {
  const k = mod.kind;
  const { ObjectFlags, TypeFlags } = mod.host.backend.sync;
  const out: Ast.VariableDeclaration[] = [];
  // Whether a value of a type may be or hold a function called with schema data, a few levels down.
  const holds = (type: Sync.Type, depth: number): boolean => {
    const value = withoutNullish(mod, type);
    if (isLoose(mod, value)) return true;
    if (value.flags & TypeFlags.Union) return (value as Sync.UnionOrIntersectionType).getTypes().some((member) => holds(member, depth));
    if (mod.facts.callSignaturesOf(value).length) return fixedDataParameters(mod, value).length > 0;
    if (!(value.flags & TypeFlags.Object) || mod.facts.carried(value).length) return false;
    if (depth > 3) return true;
    return mod.checker.getPropertiesOfType(value).some((property) => {
      const held = mod.facts.propertyType(value, property.name);
      return !!held && holds(held, depth + 1);
    });
  };
  for (const node of prepare(mod).calls) {
    const named = providerNamed(mod, node);
    const declaration = named && declarationOf(mod, named);
    if (declaration?.kind !== k.VariableDeclaration || out.some((other) => same(other, declaration))) continue;
    const variable = declaration as Ast.VariableDeclaration;
    if (!isContextCreation(mod, variable.initializer)) continue;
    const type = typeAt(mod, variable.name);
    const reference = type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference;
    const [value] = reference ? mod.facts.typeArguments(type) : [];
    if (!value || holds(value, 0)) out.push(variable);
  }
  return out;
}

/** A call of a callback parameter with schema data of fixed types: `onSelect(todo)`, `props.renderItem(item)`. */
export function callbackSlot(mod: ModuleAnalysis, node: CallLike): { param: ParamPath; fixed: readonly number[] } | undefined {
  const k = mod.kind;
  if (node.kind !== k.CallExpression) return undefined;
  const callee = (node as Ast.CallExpression).expression;
  const inner = skipOuter(mod, callee);
  if (inner.kind === k.PropertyAccessExpression) {
    // A method of schema data or of a list (`todo.comments(...)`, `props.todos.map(...)`) is no callback.
    const receiver = typeAt(mod, (inner as Ast.PropertyAccessExpression).expression);
    if (mod.facts.direct(receiver).length || isListValue(mod, (inner as Ast.PropertyAccessExpression).expression)) return undefined;
  }
  const param = paramPathOf(mod, callee);
  if (!param?.fn.body) return undefined;
  const fixed = fixedDataParameters(mod, typeAt(mod, callee));
  return fixed.length ? { param, fixed } : undefined;
}

/** What the arguments `args` pass at `path` into them. */
export function passedIn(mod: ModuleAnalysis, args: readonly Ast.Node[], path: readonly string[]): Value {
  const values = args.map((arg) => {
    let value = resolve(mod, arg);
    for (const segment of path) {
      if (value.why && !value.targets.length) break;
      value = memberOf(mod, value, segment, arg, undefined);
    }
    return value;
  });
  return values.length ? mergeLost(mod, values) : EMPTY;
}

/**
 * What a call may pass as its parameter `index`: the argument there, the element of a
 * spread array written out (`cb(...[a, b])`, `const args = [a] as const; cb(...args)`),
 * and from a spread of anything else on, any element of it or any argument after it.
 */
export function argumentsAt(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression, index: number): Ast.Node[] {
  return pickArgument(mod, expandArguments(mod, call.arguments ?? []), index);
}

/** Arguments as `argumentsAt` reads them: each one, the elements of a spread list written out, `{ spread }` for any other. */
export function expandArguments(mod: ModuleAnalysis, args: readonly Ast.Node[]): (Ast.Node | { spread: Ast.Node })[] {
  const k = mod.kind;
  const expanded: (Ast.Node | { spread: Ast.Node })[] = [];
  for (const arg of args) {
    if (arg.kind !== k.SpreadElement) {
      expanded.push(arg);
      continue;
    }
    let list = skipOuter(mod, (arg as Ast.SpreadElement).expression);
    if (list.kind === k.Identifier) {
      const declaration = declarationOf(mod, list);
      const variable = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration) : undefined;
      if (variable && unchangedList(mod, variable)) list = skipOuter(mod, variable.initializer!);
    }
    const elements = list.kind === k.ArrayLiteralExpression ? (list as Ast.ArrayLiteralExpression).elements : undefined;
    if (elements && !elements.some((element) => element.kind === k.SpreadElement || element.kind === k.OmittedExpression)) expanded.push(...elements);
    else expanded.push({ spread: (arg as Ast.SpreadElement).expression });
  }
  return expanded;
}

/** What `expanded` arguments may pass as parameter `index` (see `argumentsAt`). */
export function pickArgument(mod: ModuleAnalysis, expanded: readonly (Ast.Node | { spread: Ast.Node })[], index: number): Ast.Node[] {
  if (index < 0) return [];
  const unknown = expanded.findIndex((arg) => 'spread' in arg);
  if (unknown < 0 || index < unknown) {
    const arg = expanded[index];
    return arg && !('spread' in arg) ? [arg] : [];
  }
  return expanded.slice(unknown).map((arg) => ('spread' in arg ? arg.spread : arg));
}

/** A callback or component handed on through more components or functions than are followed (`Binders.overflow`): TACTIQL1055 where it is called. */
export function reportTooManyHops(mod: ModuleAnalysis, callee: Ast.Node): void {
  reportAt(mod, 'error', codes.callbackUnbound, callee,
    `"${textOf(mod, callee)}" is passed on through more than ${MAX_CALLBACK_HOPS} components or functions before it gets here, which the ` +
    'compiler does not follow, so what the functions passed for it read cannot be added to the query. Pass the callback on fewer times.', { recipe: 'pass-fewer-times' });
}

/**
 * `onSelect(todo)`, where `onSelect` is a parameter: the fragments of every function
 * the project binds to it (`<Row onSelect={(t) => ...} />`, found through `bindersOf`)
 * are spread on what is passed, merged into it when the document is linked. What the
 * declared parameter types name structurally is selected here too.
 */
export function spreadBinders(mod: ModuleAnalysis, call: Ast.CallExpression, param: ParamPath, fixed: readonly number[]): void {
  const binders = mod.host.bindersOf(param.fn, param.index, param.path);
  if (binders.overflow) reportTooManyHops(mod, call.expression);
  else if (binders.unknown && mayBeProjectFunction(mod, call.expression)) {
    reportUnresolved(mod, call, binders.unknown);
    return;
  }
  spreadEach(mod, call, binders.fns, fixed);
  const signature = mod.checker.getResolvedSignature(call);
  for (const index of fixed) {
    for (const arg of argumentsAt(mod, call, index)) sink(mod, arg, mod.facts.parameterType(signature, index), undefined);
  }
}

/**
 * What calling a callback parameter returns (`const picked = props.pick(todos)`): what
 * each function bound to it returns of its parameters, replayed on what this call
 * passes. Data a bound function gets from elsewhere cannot be added to, so it is an
 * error. With no function bound in the project, the result can only be checked by the
 * development guard: it reads from what this call passes, as a library function's would.
 */
export function callbackResult(mod: ModuleAnalysis, call: Ast.CallExpression, param: ParamPath): Value {
  const typenames = carriedAt(mod, call);
  if (!typenames.length && !typeHolds(mod, typeAt(mod, call))) return EMPTY;
  const values: Value[] = [];
  for (const fn of mod.host.bindersOf(param.fn, param.index, param.path).fns) {
    for (const returned of mod.host.summaryFor(fn)) {
      if (returned.kind === 'opaque' || returned.kind === 'query') {
        if (returned.kind === 'opaque' && returned.why === REPORTED) return { targets: EMPTY.targets, why: REPORTED };
        const at = mod.host.position(fn);
        // (A reason that says the same again is left out.)
        const why = returned.kind === 'opaque' && !returned.why.includes('does not get through its parameters') ? ` (${returned.why})` : '';
        reportAt(mod, 'error', codes.callbackReturn, call,
          `"${textOf(mod, call.expression)}" returns what the function passed for it returns, and the one at ${at} returns data it does not ` +
          `get through its parameters${why}, so the fields read from the result here cannot ` +
          `be added to its query. Return data from what "${textOf(mod, call.expression)}" is called with, or read the fields in that function.`,
          { recipe: 'return-from-parameters' });
        return { targets: EMPTY.targets, why: REPORTED };
      }
      values.push(fromReturned(mod, returned, call, fn, []));
    }
  }
  if (values.length) return mergeLost(mod, values);
  const passed = returnSources(mod, call.arguments);
  if (typeof passed === 'string') return { targets: EMPTY.targets, why: passed };
  const targets = compatible(mod, union(mod, passed).targets, typenames);
  return targets.length ? { targets } : EMPTY;
}

/**
 * A callback parameter handed on (`todos.forEach(visit)`, `items.map(renderItem)`,
 * `<List items={todos} renderItem={renderItem} />` with a generic `List`): the callee
 * can only call it with what it is given here, so the fragments of the functions bound
 * to it are spread on that. A project function that calls it with data of fixed types
 * finds the functions bound to it itself, through this call (see `callbacksPassed`).
 */
export function passCallbacks(mod: ModuleAnalysis, node: CallLike, inputs: readonly Input[], receiver: Ast.Node | undefined): void {
  const k = mod.kind;
  let target: FnNode | undefined | null = null;
  for (const input of inputs) {
    if (input.spread) continue;
    const expression = skipOuter(mod, input.expression);
    if (expression.kind !== k.Identifier && expression.kind !== k.PropertyAccessExpression && expression.kind !== k.CallExpression) continue;
    const param = paramPathOf(mod, expression);
    if (!param?.fn.body) continue;
    const fixed = fixedDataParameters(mod, typeAt(mod, input.expression));
    if (!fixed.length) continue;
    if (target === null) target = calleeFunction(mod, node);
    const declared = expectedAt(mod, { node, fn: target, entry: undefined }, input.index, input.name, input.expression);
    if (target && declared && fixedDataParameters(mod, declared).length) {
      feedCallbacks(mod, target);
      continue;
    }
    // `useCallback(onSelect, [onSelect])` is the callback itself (see `paramPathOf`).
    if (isCallLike(mod, node) && hookName(mod, skipOuter(mod, node.expression)) === 'useCallback') continue;
    if (!declared || isLoose(mod, withoutNullish(mod, constraintOf(mod, declared)))) continue;
    const { fns: binders, overflow } = mod.host.bindersOf(param.fn, param.index, param.path);
    if (overflow) reportTooManyHops(mod, input.expression);
    if (!binders.length) continue;
    const callee = calleeText(mod, node);
    const label = textOf(mod, input.expression);
    const others = inputs.filter((other) => other !== input && !other.spread && !isFunctionLiteral(mod, skipOuter(mod, other.expression)));
    const sources = [receiver, ...others.map((other) => other.expression)].filter((other): other is Ast.Node => !!other && carriedAt(mod, other).length > 0);
    if (!sources.length) {
      reportAt(mod, 'error', codes.callbackData, input.expression,
        `"${callee}" may call "${label}" with data from anywhere: nothing passed to it alongside carries the data, and its code is out of sight ` +
        `or does not say which data it passes. Call "${label}" here with the data, or pass it to a function of this project that does.`, { recipe: 'call-where-data' });
      continue;
    }
    const value = union(mod, sources);
    if (!value.targets.length) {
      untraceable(mod, input.expression, value.why);
      continue;
    }
    for (const fn of binders) {
      const entry = mod.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) addSpread(mod, value.targets, slot, entry!, input.expression, undefined, true);
    }
  }
}

/**
 * Functions handed to a project function that calls them with schema data of fixed
 * types (`onSelect={(todo) => ...}`): that function's side spreads what they read
 * where it calls them (see `spreadBinders`), finding them through `callbacksPassed`.
 * What it cannot find there is an error here, or its reads would not be fetched.
 */
export function bindCallbacks(mod: ModuleAnalysis, node: CallLike, inputs: readonly Input[]): void {
  const { TypeFlags } = mod.host.backend.sync;
  const k = mod.kind;
  let target: FnNode | undefined | null = null;
  // Function literals handed to calls are not among the inputs (see `spreadsFor`).
  const literals: Input[] = isCallLike(mod, node)
    ? (node.arguments ?? []).flatMap((arg, index) => (isFunctionLiteral(mod, skipOuter(mod, arg)) ? [{ index, name: undefined, expression: arg, spread: false }] : []))
    : [];
  const callable = (expression: Ast.Node) => {
    const type = typeAt(mod, expression);
    return !!(type.flags & (TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection)) && !carriedAt(mod, expression).length &&
      mod.facts.callSignaturesOf(type).length > 0;
  };
  // Objects that may hold functions: their properties are checked whole. An argument, or
  // a JSX attribute (`<Row formatter={formatter} />`).
  const holding = (expression: Ast.Node) => {
    if (isFunctionLiteral(mod, skipOuter(mod, expression))) return false;
    const type = withoutNullish(mod, typeAt(mod, expression));
    // An `any` may hold any function where the callee expects one.
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
    // (`Object.assign({ n: 1 }, { render })` is an intersection of the objects it merges.)
    return !!(type.flags & (TypeFlags.Object | TypeFlags.Intersection)) && !carriedAt(mod, expression).length && !mod.facts.callSignaturesOf(type).length;
  };
  const holders: { expression: Ast.Node; index: number; name: string | undefined }[] = isCallLike(mod, node)
    ? (node.arguments ?? []).flatMap((arg, index) => (arg.kind !== k.SpreadElement && holding(arg) ? [{ expression: arg, index, name: undefined }] : []))
    : inputs.flatMap((input) => (!input.spread && input.name !== undefined && holding(input.expression) ? [{ expression: input.expression, index: input.index, name: input.name }] : []));
  if (holders.length) {
    target = calleeFunction(mod, node);
    if (target) bindHeldCallbacks(mod, node, target, holders);
  }
  // Lists handed to a function of this project: callbacks in their items.
  const lists = inputs.filter((input) => !input.spread && !primitiveOnly(mod, input.expression) && !isFunctionLiteral(mod, skipOuter(mod, input.expression)));
  if (lists.length) {
    if (target === null) target = calleeFunction(mod, node);
    if (target) for (const input of lists) if (mod.facts.isList(withoutNullish(mod, typeAt(mod, input.expression)))) bindListedCallbacks(mod, node, target, input);
  }
  for (const input of [...inputs, ...literals]) {
    const expression = skipOuter(mod, input.expression);
    // A spread in an argument is part of the object `bindHeldCallbacks` checks.
    if (input.spread && isCallLike(mod, node)) continue;
    // A property a later one overrides is never called.
    if (input.name !== undefined && isCallLike(mod, node) && overridden(mod, input.expression)) continue;
    if (input.spread) {
      if (expression.kind === k.ObjectLiteralExpression) continue; // its properties are followed one by one
      const param = paramPathOf(mod, expression);
      if (target === null) target = calleeFunction(mod, node);
      if (!target) return;
      if (param) {
        feedCallbacks(mod, target);
        continue;
      }
      // A spread the compiler cannot follow must not hand over a callback of fixed data.
      const given = withoutNullish(mod, typeAt(mod, input.expression));
      if (!(given.flags & TypeFlags.Object)) continue;
      // Properties written after the spread override what it passes.
      const later = new Set(inputs.slice(inputs.indexOf(input) + 1).filter((other) => other.index === input.index).map((other) => other.name));
      const passed = mod.checker.getPropertiesOfType(given).filter(({ name }) => !later.has(name));
      const taken = passed.length > 1 ? expectedAt(mod, { node, fn: target, entry: undefined }, input.index, undefined, input.expression) : undefined;
      const members = taken && withoutNullish(mod, constraintOf(mod, taken));
      if (members && members.flags & (TypeFlags.Object | TypeFlags.Intersection)) mod.facts.prefetchPropertyTypes(passed, undefined, members);
      for (const property of passed) {
        const declared = expectedAt(mod, { node, fn: target, entry: undefined }, input.index, property.name, input.expression);
        if (!declared || !fixedDataParameters(mod, declared).length) continue;
        reportAt(mod, 'error', codes.callbackUnbound, input.expression,
          `Cannot see which function "${textOf(mod, input.expression)}" passes as "${property.name}": "${calleeText(mod, node)}" calls it with ` +
          `schema data, and what that function reads has to be added to the query. Pass "${property.name}" explicitly after the spread: a ` +
            'function written here or declared in this project. When it calls one whose code is out of sight, that one takes only what it ' +
            `needs: an id, or a type with the fields it reads (${pickOf(mod, declared)}).`, { recipe: 'pass-callback-explicitly' });
      }
      continue;
    }
    if (isFunctionLiteral(mod, expression) ? false : !callable(input.expression)) continue;
    if (target === null) target = calleeFunction(mod, node);
    if (!target) return;
    const declared = expectedAt(mod, { node, fn: target, entry: undefined }, input.index, input.name, input.expression);
    if (!declared || !fixedDataParameters(mod, declared).length) continue;
    const passed = callbacksIn(mod, input.expression);
    if (passed.fns.length || passed.params.length) feedCallbacks(mod, target);
    const callee = calleeText(mod, node);
    const label = input.name === undefined ? `argument ${input.index + 1}` : `"${input.name}"`;
    // Each part it cannot see into, at that part (`flag ? made() : madeOther()`: both): an error on one branch says
    // nothing of the other.
    for (const unknown of passed.unknowns ?? (passed.unknown ? [passed.unknown] : [])) {
      const local = unknown.getSourceFile().fileName === mod.file;
      const what = local ? `"${codeLine(mod, unknown)}"` : `"${foreignText(mod, unknown)}" (${mod.host.position(unknown)})`;
      // Picked from an object of this module written out (`handlers[kind]!`): by a key typed as its names, each function it may
      // be is followed (`cells[key](todo)`), once the object's own type no longer lets it hold others (Record<string, ...>).
      const picked = local ? pickedFromWritten(mod, unknown) : undefined;
      const instead = picked
        ? `Pick it by a key typed as the names of "${picked.object}" (${picked.key} as keyof typeof ${picked.object})` +
          `${picked.typed ? `, and declare "${picked.object}" without its type, which lets it hold any key (each function's parameter typed instead)` : ''}: the compiler then adds what each ` +
          `function it may be reads (${label.replaceAll('"', '')}={${picked.object}[${picked.key} as keyof typeof ${picked.object}]}).`
        : 'Pass a function written here or declared in this project, or a prop of this component; a function written here that calls ' +
          `one out of sight hands it only what it needs (an id), or that function takes only the fields it reads (${pickOf(mod, declared)}).`;
      reportAt(mod, 'error', codes.callbackUnbound, local ? unknown : input.expression,
        `Cannot see which function ${what} is: "${callee}" calls what is passed as ${label} with schema data, and what ` +
        `that function reads has to be added to the query. ${instead}`, { recipe: 'pass-function-written' });
    }
    if (!passed.fns.length) continue;
    const found = mod.host.bindersOf(target, input.index, input.name === undefined ? [] : [input.name]);
    for (const fn of passed.fns) {
      if (found.fns.some((other) => same(other, fn) && other.getSourceFile().fileName === fn.getSourceFile().fileName)) continue;
      // A tag held by a const of the function or module (`const Row = rows[density] ?? Compact`): the component or components it holds,
      // by their names.
      const held = found.overflow ? undefined : heldComponents(mod, callee, node);
      if (held && held.names.length > 1) {
        const [first, second] = held.names;
        reportAt(mod, 'error', codes.callbackUnbound, input.expression,
          `"${callee}" calls what is passed as ${label} with schema data, but "${callee}" is picked when the program runs ` +
            `("${held.text}"), and the compiler cannot connect this call to the code of each component it may be, so what this function ` +
            `reads would not be fetched. Render each component by its name where it is picked (\`... ? <${first} ... /> : <${second} ... />\`).`,
          { recipe: 'render-each-by-name' });
        break;
      }
      const named = held?.names.length === 1 ? held.names[0]! : callee;
      reportAt(mod, 'error', codes.callbackUnbound, input.expression,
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
function bindHeldCallbacks(mod: ModuleAnalysis, call: CallLike, target: FnNode, holders: readonly { expression: Ast.Node; index: number; name: string | undefined }[]): void {
  const { TypeFlags } = mod.host.backend.sync;
  const callee = calleeText(mod, call);
  const check = (arg: Ast.Node, type: Sync.Type | undefined, depth: number): void => {
    // (A list's items are `bindListedCallbacks`'s; its methods are no callbacks it holds: `todos={[]}`.)
    if (!type || !(type.flags & TypeFlags.Object) || mod.facts.callSignaturesOf(type).length || carriedAt(mod, arg).length || mod.facts.isList(type)) return;
    const properties = mod.checker.getPropertiesOfType(type);
    mod.facts.prefetchCallbacks(type, properties);
    for (const property of properties) {
      const declared = mod.facts.propertyType(type, property.name);
      const held = declared && withoutNullish(mod, declared);
      if (!held) continue;
      noteGetterReader(mod, call, target, held);
      if (!fixedDataParameters(mod, held).length) {
        // An object of functions held in it (`menu({ todo, actions: removal })`, `deep({ more: { actions } })`): checked the same way.
        if (depth < 4 && held.flags & TypeFlags.Object && !mod.facts.callSignaturesOf(held).length && !mod.facts.isList(held) && !mod.facts.carried(held).length) {
          for (const value of propertyValues(mod, arg, property.name).values) check(value, held, depth + 1);
        }
        continue;
      }
      const found = propertyValues(mod, arg, property.name);
      if (found.values.length || found.params.length) feedCallbacks(mod, target);
      const unknown = found.unknown ?? found.values.map((value) => callbacksIn(mod, value).unknown).find((node) => !!node);
      if (!unknown) continue;
      // (What this very call writes into it, `setDone(box)`: followed, or refused, where the object is read.)
      if (isCallLike(mod, call) && writesThrough(mod, call, (call.arguments ?? []).findIndex((other) => same(other, arg)))) continue;
      reportAt(mod, 'error', codes.callbackUnbound, unknown,
        `Cannot see which function "${textOf(mod, unknown)}" puts in "${property.name}": "${callee}" calls it with schema data, and what ` +
        `that function reads has to be added to the query. Pass "${property.name}" in an object literal written here, as a function ` +
        'written here or declared in this project, or a prop of this component.', { recipe: 'pass-function-written' });
    }
  };
  for (const { expression: arg, index, name } of holders) {
    const declared = expectedAt(mod, { node: call, fn: target, entry: undefined }, index, name, arg);
    check(arg, declared && withoutNullish(mod, constraintOf(mod, declared)), 0);
  }
}

/**
 * A list handed to a project function that calls functions held in its items with
 * schema data (`columns={[{ cell: (row) => row.total }]}`): each is found as
 * `callbacksPassed` finds it (see `elementValues`), and a list or item the compiler
 * cannot see into is an error, or what the functions there read would not be fetched.
 */
function bindListedCallbacks(mod: ModuleAnalysis, node: CallLike, target: FnNode, input: Input): void {
  const declared = expectedAt(mod, { node, fn: target, entry: undefined }, input.index, input.name, input.expression);
  if (!declared) return;
  let paths = heldCallbackPaths(mod, declared, 0);
  if (!paths.length) {
    // A generic function (`table<Row>(rows: Row[], columns: Column<Row>[])`): the type at this call, `Column<Todo>[]`.
    const signature = signatureOf(mod, node);
    if (mod.checker.isUnknownSignature(signature) || !signature.typeParameters?.length && !mod.facts.declaredSignature(target).typeParameters?.length) return;
    const parameter = mod.facts.parameterType(signature, input.index);
    const instantiated = input.name === undefined ? parameter : mod.facts.propertyType(withoutNullish(mod, parameter), input.name);
    if (!instantiated) return;
    paths = heldCallbackPaths(mod, instantiated, 0);
    if (!paths.length) return;
  }
  feedCallbacks(mod, target);
  for (const path of paths) {
    let values: Ast.Node[] = [input.expression];
    let unknown: Ast.Node | undefined;
    for (const segment of path) {
      const next: Ast.Node[] = [];
      for (const value of values) {
        const found = propertyValues(mod, value, segment);
        next.push(...found.values);
        unknown ??= found.unknown;
      }
      values = next;
    }
    unknown ??= values.map((value) => callbacksIn(mod, value).unknown).find((found) => !!found);
    if (!unknown) {
      spreadForeignCallbacks(mod, node, input, values.flatMap((value) => callbacksIn(mod, value).fns));
      continue;
    }
    const name = path.filter((segment) => segment !== ELEMENT).join('.');
    const list = textOf(mod, unknown);
    // Its type is all that is known: the function may call what the items hold, or only add to the list.
    const may = `Cannot see which functions "${list}" holds: "${calleeText(mod, node)}" may call the "${name}" of its items with schema data, ` +
      'and what those functions read has to be added to the query';
    // A const list that some module adds to (it may be the function it is handed to): where.
    const held = skipOuter(mod, unknown);
    const declaration = held.kind === mod.kind.Identifier ? declarationOf(mod, held) : undefined;
    const writer = declaration?.kind === mod.kind.VariableDeclaration ? mod.host.listWriter(declaration as Ast.VariableDeclaration) : undefined;
    if (writer) {
      reportAt(mod, 'error', codes.callbackUnbound, unknown,
        `${may}, but ${changedAt(mod, list, writer, true)}. Write every item where "${list}" is declared and have no module add to it or change ` +
        `its items (\`[...${list}, more]\` makes another list instead).`, { recipe: 'write-holder-out' });
      return;
    }
    reportAt(mod, 'error', codes.callbackUnbound, unknown,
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
function spreadForeignCallbacks(mod: ModuleAnalysis, node: CallLike, input: Input, fns: readonly FnNode[]): void {
  const foreign = fns.filter((fn) => fn.getSourceFile().fileName !== mod.file);
  if (!foreign.length) return;
  const { inputs, receiver } = callInputs(mod, node);
  const others = inputs.filter((other) => other !== input && !other.spread && !isFunctionLiteral(mod, skipOuter(mod, other.expression)));
  const sources = [receiver, ...others.map((other) => other.expression)].filter((other): other is Ast.Node => !!other && carriedAt(mod, other).length > 0);
  if (!sources.length) {
    reportAt(mod, 'error', codes.callbackData, input.expression,
      `"${calleeText(mod, node)}" may call the functions of "${textOf(mod, input.expression)}" with data from anywhere: nothing passed to it ` +
      'alongside carries the data. Call those functions here with the data, or pass the data with them.', { recipe: 'call-where-data' });
    return;
  }
  const value = union(mod, sources);
  if (!value.targets.length) {
    untraceable(mod, input.expression, value.why);
    return;
  }
  for (const fn of foreign) {
    const entry = mod.host.entryFor(fn);
    for (const slot of entry?.slots ?? []) addSpread(mod, value.targets, slot, entry!, input.expression, undefined, true);
  }
}

/** The paths in a type, through lists and objects, to functions that take schema data of fixed types. */
function heldCallbackPaths(mod: ModuleAnalysis, type: Sync.Type, depth: number): string[][] {
  // The props type of every element of a component is asked about, often the same one.
  const key = `${type.id}:${depth}`;
  let paths = mod.heldPaths.get(key);
  if (!paths) mod.heldPaths.set(key, (paths = heldCallbackPathsUncached(mod, type, depth)));
  return paths;
}

function heldCallbackPathsUncached(mod: ModuleAnalysis, type: Sync.Type, depth: number): string[][] {
  const { TypeFlags, IndexKind } = mod.host.backend.sync;
  const base = withoutNullish(mod, constraintOf(mod, type));
  if (depth > 3 || !(base.flags & TypeFlags.Object)) return [];
  if (mod.facts.isList(base)) {
    const item = mod.checker.getIndexTypeOfType(base, IndexKind.Number);
    return item ? heldCallbackPaths(mod, item, depth + 1).map((path) => [ELEMENT, ...path]) : [];
  }
  if (depth === 0) return [];
  if (mod.facts.callSignaturesOf(base).length) return fixedDataParameters(mod, base).length ? [[]] : [];
  const properties = mod.facts.mayHold(mod.checker.getPropertiesOfType(base));
  return properties.flatMap((property) => {
    const held = mod.facts.propertyType(base, property.name);
    return held ? heldCallbackPaths(mod, held, depth + 1).map((path) => [property.name, ...path]) : [];
  });
}

/** A property of an object literal that a later property or spread of the same literal replaces. */
function overridden(mod: ModuleAnalysis, value: Ast.Node): boolean {
  const k = mod.kind;
  const property = value.parent;
  const literal = property?.parent;
  if (!property || !literal || literal.kind !== k.ObjectLiteralExpression) return false;
  if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return false;
  const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
  if (name === undefined) return false;
  const found = propertyValues(mod, literal, name);
  return !found.values.some((other) => same(other, value));
}

/**
 * Which functions a callee may run: the one decision every call, callback, JSX tag and
 * summary of what a function runs goes through. A function is "the one that runs" only
 * when the value it is taken from is followed to where it is made; otherwise the
 * candidates are every function of the project the value's type admits
 * (`memberImplementations`), or `unknown` names where following stopped.
 */
export function functionsRun(mod: ModuleAnalysis, callee: Ast.Node): Passed & { unknown?: Ast.Node } {
  return functionsCalled(mod, callee);
}

/** For `callbacksIn`: a part the compiler cannot see into, the first as `unknown` and each one in `unknowns`. */
function unseenPart(mod: ModuleAnalysis, out: Passed & { unknown?: Ast.Node }, node: Ast.Node): void {
  out.unknown ??= node;
  if (!(out.unknowns ??= []).includes(node)) out.unknowns.push(node);
}

/**
 * The functions an expression handed over as a callback may be, the parameters of the
 * function around it that it passes on, the first part the compiler cannot tell (`unknown`), and each such part
 * (`unknowns`: `flag ? made() : madeOther()` has two).
 */
export function callbacksIn(mod: ModuleAnalysis, expression: Ast.Node, out: Passed & { unknown?: Ast.Node; writes?: Set<Ast.Node> } = { fns: [], params: [] }, depth = 0): Passed & { unknown?: Ast.Node } {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (isFunctionLiteral(mod, node) || (isFnNode(mod, node) && node.body)) {
    out.fns.push(node);
    return out;
  }
  if (depth < 8 && node.kind === k.ConditionalExpression) {
    const conditional = node as Ast.ConditionalExpression;
    callbacksIn(mod, conditional.whenTrue, out, depth + 1);
    return callbacksIn(mod, conditional.whenFalse, out, depth + 1);
  }
  if (depth < 8 && node.kind === k.BinaryExpression) {
    const binary = node as Ast.BinaryExpression;
    const operator = binary.operatorToken.kind;
    if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) {
      if (operator !== k.AmpersandAmpersandToken) callbacksIn(mod, binary.left, out, depth + 1);
      return callbacksIn(mod, binary.right, out, depth + 1);
    }
  }
  const param = paramPathOf(mod, node);
  if (param) {
    out.params.push(param);
    return out;
  }
  // `handlers.onSelect`, `handlers['onSelect']`: what the object written out here holds there.
  // `cellByKey[key]`, `columns[i]`, `columns.find(...)`: each one it may pick.
  const member = depth < 8 ? calleeMember(mod, node) : undefined;
  // `fns[0]`: an item of a list, any of them.
  const index = member?.name !== undefined && /^\d+$/.test(member.name) && member.receiver && mod.facts.isList(withoutNullish(mod, typeAt(mod, member.receiver)));
  const found = member?.name !== undefined ? propertyValues(mod, member.receiver, index ? ELEMENT : member.name, depth + 1) : depth < 8 ? pickedValues(mod, node, depth + 1) : undefined;
  if (out.writes && member) {
    // A member copied into another object or through a spread can
    // still hold a parameter assigned on the original object.
    const names = member.name === undefined ? computedNames(mod, member.nameNode) : [member.name];
    for (const name of names ?? [undefined]) {
      if (depth || member.name === undefined) addGetterWrites(mod, member.receiver, name, out.writes);
      if (found?.unknown && !same(found.unknown, member.receiver)) addGetterWrites(mod, found.unknown, name, out.writes);
    }
  }
  if (found) {
    // (What a Map or a ref keeps that is lost says why: see `lostKept`.)
    if (found.values.length || found.params.length || (found.unknown && mod.keptLost.has(keyOf(found.unknown)))) {
      for (const value of found.values) callbacksIn(mod, value, out, depth + 1);
      out.params.push(...found.params);
      if (found.unknown) unseenPart(mod, out, found.unknown);
      return out;
    }
  }
  // A member of a class, interface or object type whose receiver is not followed to where it is
  // made (a factory's result, a field, a `let`, a hook's value): not the one declaration the checker
  // names, but every implementation of the project the receiver's type admits.
  if (member?.name !== undefined) {
    const implemented = memberImplementations(mod, node);
    if (implemented) {
      // (Not of an object that came as `any` from a function of the project: a cast after it may name a class it is no instance of.)
      if (found?.unknown && hiddenByAny(mod, found.unknown)) {
        unseenPart(mod, out, found.unknown);
        return out;
      }
      out.fns.push(...implemented.fns);
      if (implemented.shaped) (out.shaped ??= []).push(...implemented.shaped);
      out.params.push(...implemented.params);
      if (implemented.unknown) unseenPart(mod, out, implemented.unknown);
      return out;
    }
  }
  if (depth < 8 && node.kind === k.Identifier) {
    // `const [render] = useState(() => renderText)`, `const { [kind]: Widget } = widgets`: what it may hold.
    const declaration = declarationOf(mod, node);
    const bound = declaration && declaration.getSourceFile().fileName === mod.file ? boundValues(mod, declaration, depth) : undefined;
    if (bound) {
      for (const value of bound.values) callbacksIn(mod, value, out, depth + 1);
      out.params.push(...bound.params);
      if (bound.unknown) unseenPart(mod, out, bound.unknown);
      return out;
    }
  }
  if (depth < 8 && node.kind === k.Identifier) {
    // `let W = TextWidget; if (done) W = DoneWidget`: what it is declared with, and every value assigned to it.
    const variable = declarationOf(mod, node);
    if (variable?.kind === k.VariableDeclaration && !isConstName(mod, (variable as Ast.VariableDeclaration).name) &&
        (variable as Ast.VariableDeclaration).name.kind === k.Identifier && mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, node))).length) {
      const assigned = reassigned(mod, variable);
      if (assigned === 'unknown' || assigned === undefined) {
        unseenPart(mod, out, node);
        return out;
      }
      const initializer = (variable as Ast.VariableDeclaration).initializer;
      for (const value of initializer ? [initializer, ...assigned] : assigned) callbacksIn(mod, value, out, depth + 1);
      return out;
    }
  }
  if (depth < 8 && node.kind === k.Identifier) {
    // `const onSelect = compact ? selectId : selectAll`: whichever it holds. (`const fa = A`: what `A` is, a `memo()` or
    // `forwardRef()` of a function as well as the function. `const none: typeof A | null = null`: no function.)
    const declaration = declarationOf(mod, node);
    const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    if (initializer && isConstName(mod, (declaration as Ast.VariableDeclaration).name)) {
      const inner = skipOuter(mod, initializer);
      if (inner.kind === k.ConditionalExpression || inner.kind === k.BinaryExpression || inner.kind === k.ElementAccessExpression ||
          inner.kind === k.PropertyAccessExpression || inner.kind === k.CallExpression || inner.kind === k.Identifier ||
          inner.kind === k.NullKeyword) {
        return callbacksIn(mod, inner, out, depth + 1);
      }
    }
  }
  // What a call returns: 8 calls deep, and on through calls of functions not already being followed (`hop1()` returning
  // `hop2()` ... returning a function: as many as the source writes, each once), each with the steps of its own. A call
  // of one already followed (`deep(n - 1)` in `deep`) stops at 8.
  // `lazy(() => import('./Details'))`, `dynamic(...)`: the component its loader loads, as a static import gives it.
  const lazy = node.kind === k.CallExpression ? lazyComponent(mod, node as Ast.CallExpression) : undefined;
  if (lazy && lazy !== 'unread') {
    out.fns.push(lazy.fn);
    return out;
  }
  const hop = node.kind !== k.CallExpression || transparentlyWrapped(mod, node as Ast.CallExpression) ? undefined
    : depth < CALLS_DEEP ? depth : newOnChain(mod, node as Ast.CallExpression) ? 0 : undefined;
  if (hop !== undefined) {
    const returned = returnedFunctions(mod, node as Ast.CallExpression, hop);
    if (returned) {
      out.fns.push(...returned.fns);
      out.params.push(...returned.params);
      if (returned.unknown) unseenPart(mod, out, returned.unknown);
      return out;
    }
  }
  // Only a concrete function or a value out of sight can remain here. When
  // looking for a stored parameter neither needs a type from the checker.
  if (out.writes) return out;
  if (member?.name !== undefined && mayBeOtherModule(mod, member.receiver, member.name)) {
    unseenPart(mod, out, node);
    return out;
  }
  const fn = functionFromExpression(mod, node);
  if (fn) {
    out.fns.push(fn);
    return out;
  }
  // `null`, `undefined`, a flag: no function. (`const cell = pick(kind)`: the call it comes from.)
  if (mod.facts.callSignaturesOf(typeAt(mod, node)).length) unseenPart(mod, out, madeBy(mod, node) ?? node);
  return out;
}

