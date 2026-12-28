/**
 * The functions a value may be: a callee that is a variable, a member, a choice of several (`valueCallees`), and each
 * function a call of it runs.
 */
import type { Passed } from '../analysis-results.ts';
import type { CallLike, FnNode } from '../analysis-types.ts';
import { ELEMENT, ELEMENT_PARAMETERS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isFnNode, isWrapper, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { actionsOf, calleeFunction, functionFromExpression } from '../spreads/actions.ts';
import { addGetterWrites, bindingSource, functionsAlong, paramPathOf, valuesAlong } from './parameter-paths.ts';
import { boundValues, constMapEntries, isGlobalObject } from '../spreads/held-values.ts';
import { declarationOf, signatureOf, typeAt } from '../checker-access.ts';
import { callbacksIn, expandArguments, pickArgument } from './bound-callbacks.ts';
import { isAssignment, isConstName } from '../bindings/assignments.ts';
import { contextReadAt } from '../contexts/context-shapes.ts';
import { contextBinding } from '../ambient-values.ts';
import { withoutNullish } from './expected-types.ts';
import { isLoose } from '../packages/selected-types.ts';
import { callbacksPassed } from './feed-callbacks.ts';
import { isListValue } from '../resolution/member-types.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { boundOf } from '../places/called-writes.ts';
import { invokedBy } from '../places/called-classes.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { mayHoldSchema } from './passed-through.ts';
import { spreadEach } from './called-values.ts';
import { assignedWrite } from '../spreads/list-writes.ts';
import { importedRegistry } from '../spreads/picked-values.ts';
import { originsOf, type Made } from './function-origins.ts';
import { writtenFor, writtenForItsType } from './declared-implementers.ts';
import { implementationOf } from '../fragment-arguments.ts';
import { comparatorMessage, isDeclarationName, isMemoSignature, memoComparator, outermost, projectedSlots } from '../owners/comparators.ts';
import { unionMembers } from '../packages/row-types.ts';
import { recordSlots } from '../owners/record-slots.ts';
import { shortText } from '../provenance.ts';
import { primitiveType } from '../module/captures.ts';

/** The functions a callee may be: as `callbacksIn` finds them, and through `bindingSource` for a name bound by a pattern or a loop. */
export function functionsCalled(mod: ModuleAnalysis, callee: Ast.Node, writes?: Set<Ast.Node>): Passed {
  const node = skipOuter(mod, callee);
  // The `run` of one of several actions (`const run = useEither(flag)`, a hook returning `flag ? remove : archive`).
  const actions = node.kind === mod.kind.Identifier || node.kind === mod.kind.PropertyAccessExpression ? actionsOf(mod, node) : undefined;
  if (actions && actions.length > 1) return { fns: [...actions], params: [] };
  // A function read from a context (`const remove = useContext(Remove)`, `const { remove } = useContext(Actions)`, `actions.remove`): what its providers put there.
  const provided = providedFunctions(mod, node);
  if (provided) return provided;
  if (node.kind === mod.kind.Identifier && !paramPathOf(mod, node) && !boundValues(mod, declarationOf(mod, node), 0)) {
    const source = bindingSource(mod, declarationOf(mod, node));
    if (source && 'param' in source) return { fns: [], params: [source.param] };
    if (source && writes) {
      const held = valuesAlong(mod, source.expression, source.path);
      for (const item of held.values) writes.add(item);
      if (held.unknown) addGetterWrites(mod, held.unknown, source.path.at(-1), writes);
      return { fns: [], params: held.params };
    }
    if (source) return functionsAlong(mod, source.expression, source.path);
  }
  return callbacksIn(mod, node, writes ? { fns: [], params: [], writes } : undefined);
}

/** The functions put, anywhere in the project, where a callee is taken out of or passed from (see function-origins.ts). */
export function functionsPut(mod: ModuleAnalysis, callee: Ast.Node): { fns: readonly FnNode[]; made: readonly Made[]; open: boolean } {
  const { fns: put, made, open } = mod.host.functionsKept(originsOf(mod, callee));
  const sure = put.filter(({ weak }) => !weak).map(({ fn }) => fn);
  // (Of what code out of the project is given, the functions the callee can be by its type.)
  const weak = put.filter((each) => each.weak).map(({ fn }) => fn);
  const type = weak.length ? withoutNullish(mod, typeAt(mod, callee)) : undefined;
  return { fns: [...sure, ...(!type || isLoose(mod, type) ? weak : weak.filter((fn) => mod.checker.isTypeAssignableTo(typeAt(mod, fn), type)))], made, open };
}

/**
 * `functionsCalled`, with what the callers of the function around pass where the callee is a parameter of it, and what is put,
 * anywhere in the project, in the table, class, context or store the callee is taken out of (see function-origins.ts).
 */
export function functionsHeld(mod: ModuleAnalysis, callee: Ast.Node): readonly FnNode[] {
  const { fns: found, params, shaped } = functionsCalled(mod, callee);
  const { fns: kept, open } = functionsPut(mod, callee);
  // By its shape alone, a method of the same name of another type is one too: not where the compiler knows where it comes from.
  const near = shaped && (!open && kept.length ? kept : writtenFor(mod, callee, shaped));
  const fns = near ? found.filter((fn) => near.some((other) => same(other, fn)) || !shaped.some((other) => same(other.fn, fn))) : found;
  const held = [...fns, ...params.flatMap((param) => mod.host.bindersOf(param.fn, param.index, param.path).fns), ...kept];
  return (held.length ? held : writtenForItsType(mod, callee)).filter((fn, index, every) => every.findIndex((other) => same(other, fn)) === index);
}

/** The functions of the project in a value made of others (`columns` of `useTable({ data, columns })`), put there anywhere in it. */
export function functionsIn(mod: ModuleAnalysis, value: Ast.Node): readonly FnNode[] {
  return mod.host.functionsKept(originsOf(mod, value)).fns.map(({ fn }) => fn);
}

/**
 * The functions a callee read from a context may be: what every provider of the context
 * puts in its value there (see `contextFunctions`). Undefined when the callee is not read
 * from a context the compiler finds by its name.
 */
function providedFunctions(mod: ModuleAnalysis, callee: Ast.Node): Passed | undefined {
  const k = mod.kind;
  let source: { expression: Ast.Node; path: readonly string[] } | undefined;
  if (callee.kind === k.Identifier) {
    const declaration = declarationOf(mod, callee);
    if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).name.kind === k.Identifier &&
        (declaration as Ast.VariableDeclaration).initializer && isConstName(mod, (declaration as Ast.VariableDeclaration).name)) {
      source = { expression: (declaration as Ast.VariableDeclaration).initializer!, path: [] };
    } else {
      const bound = bindingSource(mod, declaration);
      if (bound && 'expression' in bound) source = bound;
    }
  } else if (callee.kind === k.PropertyAccessExpression) {
    const receiver = skipOuter(mod, (callee as Ast.PropertyAccessExpression).expression);
    const name = (callee as Ast.PropertyAccessExpression).name.text;
    // `useContext(Actions).remove(todo)`
    if (receiver.kind === k.CallExpression) source = { expression: receiver, path: [name] };
    const declaration = receiver.kind === k.Identifier ? declarationOf(mod, receiver) : undefined;
    if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer && isConstName(mod, (declaration as Ast.VariableDeclaration).name)) {
      source = { expression: (declaration as Ast.VariableDeclaration).initializer!, path: [name] };
    }
  }
  const read = source && skipOuter(mod, source.expression);
  if (!read || read.kind !== k.CallExpression || source!.path.some((segment) => segment === ELEMENT)) return undefined;
  const context = contextReadAt(mod, read);
  const declaration = context && declarationOf(mod, context.named);
  if (!declaration || declaration.kind !== k.VariableDeclaration || !contextBinding(mod, context.named)) return undefined;
  const found = mod.host.contextFunctionsOf(declaration as Ast.VariableDeclaration, source!.path);
  return found.fns.length || found.params.length ? found : undefined;
}

/** Whether a function value may be one of the project's: its type has a signature declared in the project, or says nothing. */
export function mayBeProjectFunction(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const type = withoutNullish(mod, typeAt(mod, expression));
  if (isLoose(mod, type)) return true;
  return mod.facts.callSignaturesOf(type).some((signature) => !signature.declaration || !isExternalPath(signature.declaration.path));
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
export function literalBinders(mod: ModuleAnalysis, fn: FnNode, index: number, path: readonly string[]): Passed {
  const k = mod.kind;
  let holder: Ast.Node = fn;
  while (holder.parent && isWrapper(mod, holder.parent)) holder = holder.parent;
  const call = holder.parent;
  if (call?.kind === k.CallExpression) {
    // An immediately called function has no declaration to find references to.
    if (same((call as Ast.CallExpression).expression, holder)) return callbacksPassed(mod, call as Ast.CallExpression, index, path, true);
    const at = (call as Ast.CallExpression).arguments.findIndex((arg) => same(arg, holder));
    const member = calleeMember(mod, (call as Ast.CallExpression).expression);
    // `fns.forEach((fn, key, map) => ...)` of a `const` Map written out: its values, its keys, itself.
    if (at === 0 && member?.name === 'forEach' && constMapEntries(mod, member.receiver)) {
      if (index > 2) return { fns: [], params: [] };
      return functionsAlong(mod, member.receiver, index === 2 ? path : [ELEMENT, index === 0 ? '1' : '0', ...path]);
    }
    if (at === 0 && member?.name && Object.hasOwn(ELEMENT_PARAMETERS, member.name) && isListValue(mod, member.receiver)) {
      const element = ELEMENT_PARAMETERS[member.name]!;
      if (element.includes(index)) return functionsAlong(mod, member.receiver, [ELEMENT, ...path]);
      // `(item, i, list) => ...`
      if (index === element[element.length - 1]! + 2) return functionsAlong(mod, member.receiver, path);
      if (index === element[element.length - 1]! + 1) return { fns: [], params: [] };
    }
    if (at === 1 && index === 0 && member?.name === 'from' && isGlobalObject(mod, member.receiver, 'Array')) {
      return functionsAlong(mod, (call as Ast.CallExpression).arguments[0]!, [ELEMENT, ...path]);
    }
  }
  let named: Ast.Node | undefined = call;
  while (named && (isWrapper(mod, named) || named.kind === k.CallExpression)) named = named.parent;
  if (named?.kind === k.VariableDeclaration) return { fns: [], params: [] };
  return { fns: [], params: [], unknown: fn };
}

/**
 * For what a call returns (`resolveCall`): every function a callee that does not name its function may be (see
 * `typeOnlyCallee`), with `unknown` where the compiler cannot follow it to each one. Undefined for a callee that
 * names its function.
 */
export function valueCallees(mod: ModuleAnalysis, call: Ast.CallExpression): { fns: readonly FnNode[]; unknown?: Ast.Node } | undefined {
  const flagged = typeOnlyCallee(mod, call);
  if (flagged) {
    // (Where following finds no function at all, `R['useBracket']` of a namespace, an `any`: as the checker names it, below,
    // where a call handed schema data is refused (`spreadCallees`) and data of a hook's own query is followed by its callers.)
    const found = functionsCalled(mod, flagged);
    if (!found.fns.length) return undefined;
    return { fns: found.fns, unknown: found.unknown ?? (found.params.length ? flagged : undefined) };
  }
  // A callee that names its function, by a name that may hold others too: an alias (`const read = shows.show`, of a
  // method a prototype write replaces), a member of an object literal (`(flag ? a : b).read`). What following the
  // value finds, where it finds more than that function; otherwise the call is of that function.
  const k = mod.kind;
  const callee = skipOuter(mod, call.expression);
  const declared = calleeFunction(mod, call);
  // A value whose type is declared apart from its functions (`const pick = flag ? a : b` of `a: Pick`): the checker names
  // a function type, no function. Use every body the value can name, even a single one.
  // (Not a method of the generated schema module, `q.todos()`: what the runtime has.)
  const typed = signatureOf(mod, call).declaration;
  if (!declared && typed && !isExternalPath(typed.path) && typed.path !== mod.host.generatedPath) {
    const found = functionsCalled(mod, callee);
    return !found.unknown && !found.params.length && found.fns.length ? { fns: found.fns } : undefined;
  }
  if (!declared || isExternalPath(declared.getSourceFile().fileName)) return undefined;
  if (callee.kind === k.Identifier) {
    const declaration = declarationOf(mod, callee);
    if (!declaration || isFnNode(mod, declaration) || declaration.kind === k.ImportSpecifier || declaration.kind === k.ImportClause) return undefined;
  } else if (callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression) {
    let holder: Ast.Node = declared;
    while (holder.parent && isWrapper(mod, holder.parent)) holder = holder.parent;
    const inObject = holder.parent?.kind === k.ObjectLiteralExpression || holder.parent?.parent?.kind === k.ObjectLiteralExpression;
    if (!inObject) return undefined;
  } else return undefined;
  const found = functionsCalled(mod, callee);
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
export function typeOnlyCallee(mod: ModuleAnalysis, call: Ast.CallExpression): Ast.Node | undefined {
  const k = mod.kind;
  const declared = calleeFunction(mod, call);
  if (!declared || isExternalPath(declared.getSourceFile().fileName)) return undefined;
  const callee = skipOuter(mod, call.expression);
  if (callee.kind === k.SuperKeyword || callee.kind === k.ThisKeyword) return undefined;
  const named = functionFromExpression(mod, callee);
  if (named && same(named, declared)) return undefined;
  // A member call of a method or a property declared in a class or an object (see `memberImplementations`); not a function
  // declared on its own that the member's type was made from (`iterator.next().value`).
  const member = callee.kind === k.PropertyAccessExpression ||
    // (`row[renderRow](todo)` of a method named by a symbol too.)
    (callee.kind === k.ElementAccessExpression && !isListValue(mod, (callee as Ast.ElementAccessExpression).expression));
  if (member) {
    let holder: Ast.Node | undefined = declared;
    while (holder?.parent && isWrapper(mod, holder.parent)) holder = holder.parent;
    const parent = holder?.parent;
    const name = declared.kind === k.MethodDeclaration ? nameOfProperty(mod, (declared as Ast.MethodDeclaration).name)
      : parent?.kind === k.PropertyAssignment || parent?.kind === k.PropertyDeclaration ? nameOfProperty(mod, (parent as Ast.PropertyAssignment).name)
      : parent && isAssignment(mod, parent) ? calleeMember(mod, parent.left)?.name : undefined;
    // The member the call reads is the one declared (`shows.show` of `show() {}`), not another whose type was made from it
    // (`[...[shows.show]][Symbol.iterator]().next().value`); a key the compiler cannot name (a symbol) is taken as it.
    const key = callee.kind === k.ElementAccessExpression ? skipOuter(mod, (callee as Ast.ElementAccessExpression).argumentExpression) : undefined;
    const read = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : nameOfProperty(mod, key);
    // A key that may name several members (`box[flag ? 'a' : 'b']`): no member of one name.
    const { TypeFlags } = mod.host.backend.sync;
    if (key && read === undefined && !(typeAt(mod, key).flags & (TypeFlags.ESSymbolLike))) return callee;
    if ((declared.kind === k.MethodDeclaration || !parent ||
        parent.kind === k.PropertyAssignment || parent.kind === k.PropertyDeclaration || parent.kind === k.ClassDeclaration ||
        parent.kind === k.ClassExpression || parent.kind === k.ObjectLiteralExpression || isAssignment(mod, parent)) &&
        (read === undefined || name === undefined || read === name)) return undefined;
  }
  // A function declared with that name in scope (`declare function`, a global a script implements, an overload).
  if (callee.kind === k.Identifier) {
    const declaration = declarationOf(mod, callee);
    if (declaration && (isFnNode(mod, declaration) || declaration.kind === k.ImportSpecifier || declaration.kind === k.ImportClause)) return undefined;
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
export function spreadInvoked(mod: ModuleAnalysis, call: Ast.CallExpression): { fixed: readonly number[] } | undefined {
  const bound = boundOf(mod, call.expression);
  const invoked = bound ? undefined : invokedBy(mod, call);
  if (!bound && !invoked) return undefined;
  const fnNode = bound?.fn ?? invoked!.fn;
  const self = bound ? bound.self : invoked!.self;
  let expanded: (Ast.Node | { spread: Ast.Node })[] | undefined;
  if (bound) expanded = [...expandArguments(mod, bound.args), ...expandArguments(mod, call.arguments)];
  else if (invoked!.args) expanded = expandArguments(mod, invoked!.args);
  else {
    // `.apply(self, [a, b])`: a list written out (or a `const` of one); another list's items cannot be told.
    const member = calleeMember(mod, call.expression);
    const list = member?.name === 'apply' && isGlobalObject(mod, member.receiver, 'Reflect') ? call.arguments[2] : call.arguments[1];
    if (!list) expanded = [];
    else {
      const items = listItems(mod, list);
      expanded = items && !items.some((item) => 'spread' in item) ? items : undefined;
    }
  }
  if (!expanded) return undefined;
  const fns = followedFunctions(mod, fnNode);
  if (!fns) return undefined;
  const fixed = call.arguments.map((_, index) => index);
  if (self && (carriedAt(mod, self).length || mayHoldSchema(mod, self))) {
    const fn = textOf(mod, fnNode);
    reportAt(mod, 'error', codes.callbackUnbound, self,
      `"${textOf(mod, self)}" is schema data handed to "${fn}" as \`this\`, and the compiler does not follow what a function reads of \`this\`, ` +
      `so it cannot be added to the query. Pass it as an argument: give "${fn}" a parameter for it and call \`${fn}(${textOf(mod, self)})\`.`,
      { recipe: 'call-directly' });
    return { fixed };
  }
  // (A function's own `this: T` comes first in its parameters, and gets no argument.)
  const argsFor = (fn: FnNode, index: number) => pickArgument(mod, expanded!, hasOwnThis(mod, fn) ? index - 1 : index);
  const most = Math.max(expanded.length, ...fns.map((fn) => fn.parameters.length)) + 1;
  spreadEach(mod, call, fns, [...Array(most).keys()], argsFor);
  return { fixed };
}

/**
 * Whether a `const` holds an array literal that is all it holds: in this module, one no code writes into
 * (`assignedWrite`: a push is a write, handing it on is not); of another module, one no module changes, asked of the
 * host (`importedRegistry`).
 */
function unchangedList(mod: ModuleAnalysis, variable: Ast.VariableDeclaration): boolean {
  if (!variable.initializer || !isConstName(mod, variable.name) || skipOuter(mod, variable.initializer).kind !== mod.kind.ArrayLiteralExpression) return false;
  return variable.getSourceFile().fileName === mod.file ? !assignedWrite(mod, variable) : !!importedRegistry(mod, variable);
}

/** The elements of the array literal an expression is, or that a `const` it names holds where nothing changes it (`unchangedList`). */
export function writtenList(mod: ModuleAnalysis, expression: Ast.Node): readonly Ast.Expression[] | undefined {
  const k = mod.kind;
  let node = skipOuter(mod, expression);
  if (node.kind === k.Identifier) {
    const declaration = declarationOf(mod, node);
    const variable = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration) : undefined;
    if (variable && unchangedList(mod, variable)) node = skipOuter(mod, variable.initializer!);
  }
  return node.kind === k.ArrayLiteralExpression ? (node as Ast.ArrayLiteralExpression).elements : undefined;
}

/** `.apply()`'s list as `expandArguments` reads arguments: the items of one written out (or a `const` of one), else undefined. */
function listItems(mod: ModuleAnalysis, list: Ast.Node): (Ast.Node | { spread: Ast.Node })[] | undefined {
  const elements = writtenList(mod, list);
  return !elements || elements.some((element) => element.kind === mod.kind.OmittedExpression) ? undefined : expandArguments(mod, elements);
}

/** Whether a function declares its own `this: T`, which comes first in its parameters and gets no argument. */
export function hasOwnThis(mod: ModuleAnalysis, fn: FnNode): boolean {
  const first = fn.parameters[0];
  return first?.name.kind === mod.kind.Identifier && (first.name as Ast.Identifier).text === 'this';
}

/** The functions of the project a value is, each with its code, when the compiler follows it to all of them. */
export function followedFunctions(mod: ModuleAnalysis, value: Ast.Node): FnNode[] | undefined {
  const found = functionsCalled(mod, value);
  if (found.unknown || found.params.length || !found.fns.length) return undefined;
  const fns: FnNode[] = [];
  for (const fn of found.fns) {
    const body = implementationOf(mod, fn) ?? fn;
    if (!body.body) return undefined;
    if (!fns.some((other) => same(other, body))) fns.push(body);
  }
  return fns;
}

/** Calls which need a comparator check, including a partially applied memo. */
export function memoInputs(mod: ModuleAnalysis, memo: Ast.CallExpression): { component: Ast.Node; compare: Ast.Node | undefined; indirect: 'bind' | 'call' | undefined } | undefined {
  if (memo.arguments.length < 2) return undefined;
  let component: Ast.Node = memo.arguments[0]!;
  let compare = memoComparator(mod, memo);
  let indirect: 'bind' | 'call' | undefined;
  if (!compare) {
    const method = calleeMember(mod, memo.expression)?.name;
    if (method !== 'call' && method !== 'bind') return undefined;
    const invoked = method === 'call' ? invokedBy(mod, memo) : boundOf(mod, memo);
    if (!invoked?.args?.[0] || !mod.facts.callSignaturesOf(typeAt(mod, invoked.fn)).some((s) => isMemoSignature(mod, s))) return undefined;
    component = invoked.args[0];
    compare = invoked.args[1];
    // A bound component is absent from the later call. A callable receiver can be
    // mistaken for the component by the walk of a library wrapper's arguments.
    if (method === 'bind' || (invoked.self && !absentMemoArgument(mod, invoked.self))) indirect = method;
  }
  if (!indirect && (!compare || absentMemoArgument(mod, compare) || isObjectIs(mod, compare))) return undefined;
  return { component, compare, indirect };
}

/**
 * React calls the comparator with the component's props on updates. Its reads have no spread in the component.
 * Check at memo itself: a function imported, aliased or picked at run time need not know it is a comparator.
 * A local read already diagnosed by `comparatorWhy` has the more precise location.
 */
export function checkMemoComparators(mod: ModuleAnalysis, calls: readonly CallLike[]): void {
  const k = mod.kind;
  for (const call of calls) {
    if (call.kind !== k.CallExpression) continue;
    const memo = call as Ast.CallExpression;
    const inputs = memoInputs(mod, memo);
    if (!inputs) continue;
    const { component, compare, indirect } = inputs;
    const data = new Map<string, Sync.Type[]>();
    const spread = new Set<string>();
    // Use the component's props even if the comparator accepts a wider type, or has no body we can see.
    for (const signature of mod.facts.callSignaturesOf(typeAt(mod, indirect === 'bind' ? component : call))) {
      if (!signature.parameters.length) continue;
      for (const props of unionMembers(mod, [mod.facts.parameterType(signature, 0)])) {
        // <Row {...todo} /> with Row(props: Todo). Reading props.done is
        // itself a field read, even when it is compared only by identity.
        for (const type of mod.facts.direct(props)) spread.add(type);
        // A whole object guarantees no field. A Pick or Omit already asks for its scalar fields at the
        // place the data is passed (spreadPassThrough), but its object fields still need a fragment.
        for (const slot of recordSlots(mod, props)) data.set(slot.name, []);
        for (const name of new Set(projectedSlots(mod, props).map((slot) => slot.path[0]!))) {
          const type = mod.facts.propertyType(props, name);
          const prior = data.get(name);
          if (!prior || prior.length) data.set(name, type ? [...(prior ?? []), withoutNullish(mod, type)] : []);
        }
      }
    }
    if (!data.size && !spread.size) continue;
    if (indirect) {
      mod.memoProblems.set(memo.pos, reportAt(mod, 'error', codes.callbackUnbound, memo.expression,
        `Cannot follow the component and its comparator through memo.${indirect}(). Call memo directly: ` +
        `\`memo(${shortText(mod, component)}, compare)\`.`, { recipe: 'call-directly' }));
      continue;
    }
    if (!compare) continue;
    const fns = followedFunctions(mod, compare);
    let blocked: Ast.Node | undefined;
    if (fns) {
      for (const fn of fns) {
        const local = fn.getSourceFile() === mod.sourceFile && mod.diagnostics.find((d) =>
          d.recipe === 'compare-a-prop' && d.start >= fn.pos && d.end <= fn.end);
        if (local) {
          mod.memoProblems.set(memo.pos, local);
          continue;
        }
        blocked = comparatorUse(mod, fn, data, [...spread]);
        if (blocked) break;
      }
      if (!blocked) continue;
    }
    const where = blocked?.getSourceFile();
    const reason = blocked ? 'Cannot follow this use of query data' : 'Cannot see every function this comparison may run';
    mod.memoProblems.set(memo.pos, reportAt(mod, 'error', codes.untraceable, compare, `${reason}. ${comparatorMessage(mod, component, shortText(mod, compare))}.`, {
      recipe: 'compare-a-prop',
      related: blocked && where ? [mod.host.locate(where.fileName, blocked.getStart(where), blocked.end, 'The comparator uses the data here.')] : undefined,
    }));
  }
}

/** Do not treat a parameter named undefined as the absence of a comparator. */
function absentMemoArgument(mod: ModuleAnalysis, node: Ast.Node, depth = 0): boolean {
  const value = skipOuter(mod, node);
  if (value.kind === mod.kind.NullKeyword || value.kind === mod.kind.VoidExpression || isGlobalObject(mod, value, 'undefined')) return true;
  if (value.kind !== mod.kind.Identifier || depth >= 4) return false;
  const declaration = declarationOf(mod, value);
  if (declaration?.kind !== mod.kind.VariableDeclaration) return false;
  const variable = declaration as Ast.VariableDeclaration;
  return !!variable.initializer && isConstName(mod, variable.name) && absentMemoArgument(mod, variable.initializer, depth + 1);
}

function isObjectIs(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const method = calleeMember(mod, node);
  return method?.name === 'is' && isGlobalObject(mod, method.receiver, 'Object');
}

/** First use that may read inside a data prop. Equality can inspect the object itself, and other props are ordinary values. */
function comparatorUse(mod: ModuleAnalysis, fn: FnNode, data: ReadonlyMap<string, Sync.Type[]>, spread: readonly string[]): Ast.Node | undefined {
  const k = mod.kind;
  const readsField = (name: string | undefined) => spread.some((type) => name === undefined || !!mod.schema.field(type, name));
  const props = new Set<string>();
  const values = new Map<string, string>();
  for (const parameter of fn.parameters) {
    const name = parameter.name;
    if (parameter.dotDotDotToken) return parameter;
    if (name.kind === k.Identifier) props.add((name as Ast.Identifier).text);
    else if (name.kind === k.ObjectBindingPattern) {
      for (const element of (name as Ast.ObjectBindingPattern).elements) {
        const key = nameOfProperty(mod, element.propertyName ?? element.name);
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
    if (node.kind === k.Identifier && !isDeclarationName(mod, node)) {
      const name = (node as Ast.Identifier).text;
      if (name === 'arguments' && fn.kind !== k.ArrowFunction) blocked = node;
      if (props.has(name) || values.has(name)) {
        let value = outermost(mod, node);
        let prop = values.get(name);
        const member = value.parent && calleeMember(mod, value.parent);
        if (props.has(name) && member && same(member.receiver, node)) {
          prop = member.name;
          if (readsField(prop)) {
            blocked = value.parent;
            return;
          }
          if (prop !== undefined && !data.has(prop)) return;
          value = outermost(mod, value.parent!);
        }
        const parent = value.parent;
        const projected = prop === undefined ? undefined : data.get(prop);
        if (projected?.length && parent) {
          const field = calleeMember(mod, parent);
          if (field?.name && same(field.receiver, skipOuter(mod, value)) && projected.every((type) => {
            const found = mod.facts.propertyType(type, field.name!);
            return found && primitiveType(mod, found);
          })) return;
        }
        if (parent?.kind === k.BinaryExpression &&
            [k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken].includes((parent as Ast.BinaryExpression).operatorToken.kind)) return;
        if (parent?.kind === k.CallExpression) {
          const call = parent as Ast.CallExpression;
          if (isObjectIs(mod, call.expression) && !same(value, call.expression)) return;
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

