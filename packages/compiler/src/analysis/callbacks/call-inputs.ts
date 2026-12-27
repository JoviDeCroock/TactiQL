/**
 * What a call's input is taken for (`sinkInput`): data with its fields read by the callee's type, data compared only,
 * a list or object holding data, and calls whose callee is computed.
 */
import type { CallLike, FnNode, Input, SinkContext, Target } from '../analysis-types.ts';
import { CYCLE } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isCallLike, isWrapper, literalKey, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { blindCallee, reportBlind, unseenAt, unseenRecipe } from './unseen-code.ts';
import { copiedData } from './whole-reads.ts';
import { invokedBy } from '../places/called-classes.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { signatureOf, typeAt } from '../checker-access.ts';
import { shortText } from '../provenance.ts';
import { whyAny } from '../positions/untyped-calls.ts';
import { givenToState } from '../bindings/reducers.ts';
import { testsPresence } from '../resolution/presence-tests.ts';
import { forwardedTo, genericRest, namesItsFunction, onlyFunctionCalled } from '../packages/keyed-callbacks.ts';
import { fieldlessParameterIn, followGeneric, followStructured, genericCallees, genericFlow, heldFlow, memberHandOut, reportEscape, reportMemberHandedOut, valuesFlow } from '../packages/generic-calls.ts';
import { expectedAt, expectedAtPath, withoutNullish } from './expected-types.ts';
import { selectIndexedParameter, serializedIn, sink, untracedProjection, untracedProjectionIn } from '../packages/sinks.ts';
import { instantiatedAt, isErased } from '../positions/flow-positions.ts';
import { isLoose, selectExpected } from '../packages/selected-types.ts';
import { memberSlotsOf } from './feed-callbacks.ts';
import { formInput } from '../packages/form-values.ts';
import { castTypesOfParameter, untraceable } from '../resolution/untraced-reasons.ts';
import { libraryKeys } from './library-keys.ts';
import { libraryReadsAnything } from '../packages/unnamed-fields.ts';
import { anyParameter } from '../positions/erased-types.ts';
import { looseData } from '../packages/loose-places.ts';
import { followLoose } from '../packages/loose-uses.ts';
import { mayHoldSchema } from './passed-through.ts';
import { holdsInMembers, looseAt, rowTargets, selectHanded } from '../spreads/handed-functions.ts';
import { anyStands } from '../packages/any-places.ts';
import { resolve } from '../resolution/traced-values.ts';
import { skipOuterUp } from '../bindings/container-puts.ts';
import { isConstName } from '../bindings/assignments.ts';
import { usesOfName } from '../bindings/state-changes.ts';
import { packageCode } from '../spreads/returned-items.ts';
import { makingCall, takesIn } from '../bindings/list-fills.ts';
import { listItemTypes, unionMembers } from '../packages/row-types.ts';
import { usesOf } from '../argument-sites.ts';
import { nameOfProperty } from '../module-syntax.ts';

/**
 * Schema data handed through `f.call(self, todo)`, `f.apply(self, [todo])` or `Reflect.apply(f, self, [todo])` to an
 * `f` the compiler cannot see into (QA13 #9): typed `Function` or `(...args: any[]) => any` is TACTIQL1007 (`reportBlind`),
 * typed any TACTIQL1160, as the direct call is. (A function of the project is followed, or TACTIQL1055: see `spreadCallees`.)
 */
export function checkIndirectCalls(mod: ModuleAnalysis, calls: readonly CallLike[]): void {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  // (One already said of the data inside the literal, or of the literal: `{ item: todo }` is reported at `todo`.)
  const reported = (expression: Ast.Node) => mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' &&
    diagnostic.start < expression.end && diagnostic.end > expression.getStart(mod.sourceFile));
  for (const node of calls) {
    if (node.kind !== k.CallExpression) continue;
    const call = node as Ast.CallExpression;
    const member = calleeMember(mod, call.expression);
    const indirect = member?.name === 'call' || member?.name === 'apply';
    // A copy or a literal holding the data, handed to a callee typed `Function` (`consumer({ ...todo })`): a literal
    // argument is taken apart into what it holds before `sinkInput` sees it.
    const literals: Ast.Node[] = [];
    for (const argument of call.arguments) {
      const value = skipOuter(mod, argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument);
      if (value.kind === k.ObjectLiteralExpression || value.kind === k.ArrayLiteralExpression) literals.push(value);
    }
    if (!indirect && !literals.length) continue;
    if (call.arguments.length && blindCallee(mod, skipOuter(mod, call.expression))) {
      for (const value of literals) {
        const found = copiedData(mod, value);
        if (found.length && !reported(value)) reportBlind(mod, skipOuter(mod, call.expression), value, found);
      }
      continue;
    }
    if (!indirect) continue;
    const invoked = invokedBy(mod, call);
    if (!invoked) continue;
    const reflect = member.receiver.kind === k.Identifier && (member.receiver as Ast.Identifier).text === 'Reflect';
    const handed = invoked.args ?? (reflect ? call.arguments.slice(2, 3) : call.arguments.slice(1, 2));
    const data = handed.flatMap((expression) => {
      const value = expression.kind === k.SpreadElement ? (expression as Ast.SpreadElement).expression : expression;
      const carried = carriedAt(mod, value);
      const found = carried.length ? [...carried] : copiedData(mod, value);
      return found.length ? [{ expression: value, found }] : [];
    });
    if (!data.length) continue;
    const fn = skipOuter(mod, invoked.fn);
    if (blindCallee(mod, fn)) {
      for (const { expression, found } of data) reportBlind(mod, fn, expression, found);
      continue;
    }
    if (!(typeAt(mod, fn).flags & TypeFlags.Any)) continue;
    const name = shortText(mod, fn);
    const how = reflect ? 'Reflect.apply()' : `.${member.name}()`;
    reportAt(mod, 'error', codes.typedAny, call,
      `"${name}" is typed any here (${whyAny(mod, fn)}) and is handed schema data through ${how}, "${shortText(mod, data[0]!.expression)}": ` +
        'typed any, what it reads cannot be followed back to the query, so those fields are not fetched. ' +
        `Give "${name}" a type that says what it reads (fix the import, declare the module's types, or annotate it), or read the fields before the call and hand those.`,
      { recipe: 'type-callee' });
  }
}

/** Something passed where the callee has no fragment slot: the place it lands decides what to select. */
export function sinkInput(mod: ModuleAnalysis, input: Input, context: SinkContext): void {
  if (givenToState(mod, context.node) || testsPresence(mod, context.node)) return;
  if (!input.spread && memberHandedOut(mod, input, context)) return;
  // Landing in a rest parameter of the project's: what the function reads of its items is one
  // TACTIQL1001 there, saying how to pass the list (see `restParameterWhy`).
  // (Also where the checker names no function, a function a value of the project is, `const memoPick = memo(pick)`.)
  const called = context.fn ?? (context.node.kind === mod.kind.CallExpression && input.name === undefined && carriedAt(mod, input.expression).length
    ? onlyFunctionCalled(mod, context.node as Ast.CallExpression) : undefined);
  const rest = called?.parameters.findIndex((parameter) => !!parameter.dotDotDotToken) ?? -1;
  if (rest >= 0 && input.index >= rest && !isExternalPath(called!.getSourceFile().fileName) && (context.fn || genericRest(mod, called!.parameters[rest]!))) {
    // Typed by a type parameter (`...items: T[]`, `...args: A`), the body says nothing of the data: its items followed
    // as a list where the type is a list of the function's own (see `followGeneric`), else said here.
    if (context.node.kind === mod.kind.CallExpression && called!.body && input.name === undefined && !input.nested && carriedAt(mod, input.expression).length &&
        genericRest(mod, called!.parameters[rest]!)) {
      if (followGeneric(mod, input, context.node as Ast.CallExpression, called!)) {
        mod.indexedInputs.add(keyOf(input.expression));
        return;
      }
      const parameter = called!.parameters[rest]!;
      // Handed on whole, `fn(...args)` of a function the factory around it is given (`memo(pick)`, `debounce(log)`): what
      // each function bound there reads, a generic one followed with this call's arguments, a typed one as for any call.
      // (A generic one not followed to the end, or reached past other parameters, is said below.)
      const bound = forwardedTo(mod, parameter, called!);
      if (bound) {
        let followed = true;
        for (const fn of bound) {
          if (!fn.body || !genericFlow(mod, fn, input.index - rest, true)) continue;
          if (rest !== 0 || !followGeneric(mod, input, context.node as Ast.CallExpression, fn)) followed = false;
        }
        if (followed) return;
      }
      reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
        `"${textOf(mod, (context.node as Ast.CallExpression).expression)}" takes "${textOf(mod, input.expression)}" in its rest parameter "${shortText(mod, parameter.name)}", ` +
          `typed by a type parameter, and the compiler does not follow what it does with the arguments there, so what is read of the data there is not ` +
          `fetched. Read the fields before the call, or pass the data to a parameter of its own.`,
        { recipe: 'type-with-fields' });
    }
    return;
  }
  // A property the callee's type only has through an index signature (`Record<string, X>`)
  // has no declared type of its own; the checker's contextual type is the signature's.
  const expected = expectedAt(mod, context, input.index, input.name, input.expression) ??
    (input.name !== undefined ? mod.checker.getContextualType(input.expression as Ast.Expression) : undefined);
  const carried = carriedAt(mod, input.expression);
  // A callee typed `Function` or `(...args: any[]) => any`: whatever else is read of the data, not what it reads. A copy
  // of the data (`{ ...todo }`, a rest pattern's) or an object holding it is the data handed to it (QA13 #9).
  const handed = carried.length ? carried : !context.fn && isCallLike(mod, context.node) ? copiedData(mod, input.expression) : [];
  if (handed.length && !context.fn && isCallLike(mod, context.node) && reportBlind(mod, context.node.expression, input.expression, handed)) return;
  if (!expected) {
    if (carried.length && isCallLike(mod, context.node) && !mod.checker.isUnknownSignature(signatureOf(mod, context.node))) {
      // A reason that says what to do (a higher-order component, a type guard) is the whole message.
      if (unseenAt(mod, context).endsWith('.')) {
        reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
          `Cannot see what reads the ${carried.join(' | ')} data passed as "${textOf(mod, input.expression)}": ${unseenAt(mod, context)}`,
          { recipe: unseenRecipe(mod, unseenAt(mod, context)) });
      } else {
        // No parameter takes it (a type error first): whatever reads it reads all of it, as an argument too many does.
        serializedIn(mod, input.expression, 0);
      }
    }
    return;
  }
  // At a type the call names itself (`formatAll<{ details: { summary: string } }>(formats, todo)`): what it names.
  const instantiated = carried.length && !input.nested?.length && !input.spread ? instantiatedAt(mod, context.node, input.index, input.name) : undefined;
  if (instantiated) sink(mod, input.expression, instantiated, undefined);
  if (carried.length && context.fn?.body && context.node.kind === mod.kind.CallExpression && input.name === undefined &&
      (expected.flags & mod.host.backend.sync.TypeFlags.TypeParameter || !isLoose(mod, expected) && isErased(mod, expected)) &&
      mod.facts.direct(typeAt(mod, input.expression)).length &&
      selectIndexedParameter(mod, input, context.node as Ast.CallExpression, context.fn)) {
    mod.indexedInputs.add(keyOf(input.expression));
    return;
  }
  // Handed to a function of the project at a position of its type parameters (`pluck(todos, 'done')` of `pluck<T, K extends
  // keyof T>(items: readonly T[], key: K)`): what its body reads of each item, by the keys this call gives (see `followGeneric`).
  // A callee that may be one of several generic functions of the project (`const fn = flag ? pick : other; fn(todos,
  // 'text')`, where the checker names one of them): each followed, and the data needs nothing else here only when every
  // one is accounted for.
  const several = carried.length && context.node.kind === mod.kind.CallExpression && input.name === undefined && !input.nested &&
    (!context.fn || (!!context.fn.typeParameters?.length && !namesItsFunction(mod, context.node as Ast.CallExpression, context.fn)))
    ? genericCallees(mod, context.node as Ast.CallExpression, input.index) : undefined;
  // (Also data whose schema objects the caller gets as fragments of its members, `todo` of `{ todo }: { todo: Pick<Todo,
  // 'author'> }`, or a class component's props so typed, which the compiler does not trace: what the body hands on out of
  // sight is said there, see `followGeneric`.)
  if (!several && (carried.length || (context.fn?.typeParameters?.length && (memberSlotsOf(mod, input.expression).length || untracedProjection(mod, input.expression)))) &&
      context.fn?.body &&
      context.node.kind === mod.kind.CallExpression && input.name === undefined && !input.nested &&
      followGeneric(mod, input, context.node as Ast.CallExpression, context.fn)) {
    mod.indexedInputs.add(keyOf(input.expression));
    return;
  }
  if (several) {
    const fns = several;
    {
      let all = true;
      for (const fn of fns) all = followGeneric(mod, input, context.node as Ast.CallExpression, fn) && all;
      if (all) {
        mod.indexedInputs.add(keyOf(input.expression));
        return;
      }
    }
  }
  // A record of the data given to a function of the project typed by its own type parameter (`namesBy({ first: todo })` of
  // `byId: Record<string, T>`): each value written in the record, walked from where the body reads values (`byId[id]`,
  // `Object.values(byId)`); a record made elsewhere is not followed, and that is said.
  // A record of the data given to a function of the project typed by its own type parameter (`namesBy({ first: todo })` of
  // `byId: Record<string, T>`): each value written in the record (an input of its own, by its name), walked from where the
  // body reads values (`byId[id]`, `Object.values(byId)`); a record made elsewhere is not followed, and that is said.
  if (carried.length && context.fn?.body && context.node.kind === mod.kind.CallExpression && !input.nested?.length && !input.spread) {
    const flow = valuesFlow(mod, context.fn, input.index);
    if (flow) {
      if (input.name !== undefined) followGeneric(mod, input, context.node as Ast.CallExpression, context.fn, context.node, flow);
      else {
        reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
          `"${textOf(mod, (context.node as Ast.CallExpression).expression)}" takes "${textOf(mod, input.expression)}" as a record typed by its type parameter, ` +
            'and the compiler follows the data into it only where the record is written out in the call, so what it reads there is not fetched. ' +
            'Write the record out in the call, or read the fields before the call.',
          { recipe: 'type-with-fields' });
      }
      mod.indexedInputs.add(keyOf(input.expression));
      return;
    }
  }
  // A prop of a component of the project typed by its own type parameter (`<List<T> items={todos} />` of `{ items: readonly
  // T[] }`), or a member of an object a function of the project takes so (`show({ row: todo })` of `{ row: T }`): what its
  // body reads of it, walked as data given at `x: T` is (see `followGeneric`).
  if (carried.length && context.fn?.body && (!isCallLike(mod, context.node) || context.node.kind === mod.kind.CallExpression) &&
      input.name !== undefined && !input.nested?.length && !input.spread) {
    const flow = heldFlow(mod, context.fn, input.name, isCallLike(mod, context.node) ? input.index : 0);
    if (flow && followGeneric(mod, input, context.node, context.fn, context.node, flow)) {
      mod.indexedInputs.add(keyOf(input.expression));
      return;
    }
  }
  // Handed to a library at a position of a type parameter (`sortBy<T>(collection: List<T>, ...)`): what it reads of the
  // data is what the call's other positions of that parameter name (see `libraryKeys`).
  // Handed to a form a package makes of it (react-hook-form's `useForm`, `reset`): see `formInput`.
  if (!context.fn && formInput(mod, input, context)) return;
  if (!context.fn) filledKeys(mod, input, context);
  // Data typed with some of a schema type's fields that the compiler cannot trace (`this.props.todo` of a class component
  // typed `Pick<Todo, 'author'>`), handed to a library: what it reads of a whole schema object the data holds cannot be
  // selected, as for the schema type itself (see `sinkValue`).
  const untraced = !context.fn && !carried.length ? untracedProjectionIn(mod, input.expression, 0) : undefined;
  if (untraced) {
    untraceable(mod, untraced, undefined);
    return;
  }
  if (!context.fn && libraryKeys(mod, input, context)) return;
  // Handed to a library where its type lets it read anything (`data: any[]`, `value: unknown`): see `libraryReadsAnything`.
  if (!context.fn && libraryReadsAnything(mod, input, context, expected)) return;
  if (expected.flags & mod.host.backend.sync.TypeFlags.Any && !input.nested?.length && anyParameter(mod, context, input.index, input.expression, { prop: input.name })) return;
  // Handed to a function or component of the project at a place typed loosely (`unknown`, `object`, `{}`): followed into
  // its body, which decides (see `followLoose`).
  if ((carried.length || looseData(mod, input.expression).length) && followLoose(mod, input, context)) return;
  // (Data that only its loose type hid until here, `todos as unknown`: said above where it goes, or nowhere, as before.)
  if (!carried.length && !mayHoldSchema(mod, input.expression)) return;
  // Handed to a function or component of the project at a type built of its own type parameter that no walk above takes
  // (`showPair([todo, 1])` of `pair: readonly [T, number]`, a Map or Set of T), where T's constraint names no field: what
  // the body reads of the data there goes by where the data came from, which the compiler does not follow, so it is said,
  // not decided by the declared type (see `fieldlessParameterIn`).
  // (Not where any stands below the place, TACTIQL1160 below.)
  if (carried.length && context.fn?.body && !input.spread &&
      !(holdsInMembers(mod, withoutNullish(mod, typeAt(mod, input.expression))) && anyStands(mod, expected, withoutNullish(mod, typeAt(mod, input.expression))))) {
    const path = [...(input.name !== undefined ? [input.name] : []), ...(input.nested ?? [])];
    const at = path.length ? expectedAtPath(mod, context, input.index, path, input.expression) : expected;
    const structured = at && input.name === undefined && !path.length && isCallLike(mod, context.node) && followStructured(mod, input, context.node, context.fn);
    const parameter = !at || structured ? undefined : fieldlessParameterIn(mod, context.fn, at, input.index, input.name);
    // (A function that returns the data, `nodesOf(connection, into)`, and also puts it somewhere else: what its type names is read all the same.)
    if (parameter?.put && parameter.put !== 'read') reportEscape(mod, parameter.put, input, context.node, context.fn);
    else if (parameter) {
      const callee = isCallLike(mod, context.node) ? textOf(mod, context.node.expression) : `<${shortText(mod, context.node.tagName)}>`;
      reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
        `"${callee}" takes "${textOf(mod, input.expression)}" at a type built of its type parameter "${parameter.name}", which names no field, and the ` +
          'compiler follows the data into its body only where it takes it as that type itself, a list, record or promise of it, or a member of ' +
          'an object typed so, so what it reads there is not fetched. Pass the data as one of those, or read the fields before the call.',
        { recipe: 'type-with-fields' });
      if (!parameter.put) {
        mod.indexedInputs.add(keyOf(input.expression));
        return;
      }
    }
  }
  // Data a member, a tuple's element or a list's item holds where the parameter types it any or unknown (`key(pair)`
  // with `pair: readonly [any, number]` is TACTIQL1160; `(pair[0] as { text: string })` with unknown selects text), as
  // handed by name (`selectHanded`).
  const given = withoutNullish(mod, typeAt(mod, input.expression));
  if (context.fn?.body && input.name === undefined && isCallLike(mod, context.node) && !isLoose(mod, expected) && !mod.facts.direct(given).length) {
    if (holdsInMembers(mod, given) && anyStands(mod, expected, given) && anyParameter(mod, context, input.index, input.expression)) return;
    if (looseAt(mod, given, expected, 0)) {
      const targets = rowTargets(mod, resolve(mod, input.expression));
      selectHanded(mod, context.node, targets, given, expected, context.fn, mod.host.entryFor(context.fn), input.index, [], input.expression, 0);
      return;
    }
  }
  // A parameter typed so that it says nothing (`value: object`) of a function of the project that only compares it
  // (`value === last`, `Object.is(value, last)`): nothing is read of it.
  if (carried.length && input.name === undefined && context.fn?.body && isLoose(mod, expected) && isCallLike(mod, context.node) &&
      unreplaced(mod, context.node.expression, context.fn) && comparedOnly(mod, context.fn, input.index)) return;
  // A parameter typed unknown that the function casts to what it reads (`(todo as { text: string }).text`): that is selected.
  const casts = carried.length && input.name === undefined && context.fn && isLoose(mod, expected) ? castTypesOfParameter(mod, context.fn, input.index) : [];
  for (const cast of casts) sink(mod, input.expression, cast, undefined);
  if (casts.length) return;
  // A prop of a component of this module that spreads its props whole into a package's element (`<DataGrid {...props} />`):
  // there what it hands on is said (`spreadPassThrough`), so one cause is said once. Not into a component the code is given
  // (`<Inner {...props} />` of a higher-order component), where nothing says it.
  if (input.name !== undefined && context.fn && !isCallLike(mod, context.node) && spreadsParameter(mod, context.fn, input.index)) return;
  sink(mod, input.expression, expected, unseenAt(mod, context, { index: input.index, name: input.name }));
}

/**
 * Whether a call runs the body the checker names and no other: a function declaration or a `const` function, called by
 * its own name. A method or a member may be given another body at run time (`Fmt.prototype.format = ...`, `fmt.format = ...`).
 */
function unreplaced(mod: ModuleAnalysis, callee: Ast.Node, fn: FnNode): boolean {
  const k = mod.kind;
  if (skipOuter(mod, callee).kind !== k.Identifier) return false;
  if (fn.kind === k.FunctionDeclaration) return true;
  const declared = skipOuterUp(mod, fn.parent);
  return declared.kind === k.VariableDeclaration && isConstName(mod, (declared as Ast.VariableDeclaration).name);
}

/** Whether a function only compares a parameter (`value === last`, `Object.is(value, last)`), named and never changed. */
function comparedOnly(mod: ModuleAnalysis, fn: FnNode, index: number): boolean {
  const k = mod.kind;
  const parameter = fn.parameters[index];
  if (!parameter || parameter.name.kind !== k.Identifier || parameter.dotDotDotToken) return false;
  return usesOfName(mod, parameter.name as Ast.Identifier).every((use) => {
    let node: Ast.Node = use;
    while (node.parent?.kind === k.ParenthesizedExpression) node = node.parent;
    const parent = node.parent;
    if (parent?.kind === k.BinaryExpression) {
      const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
      return [k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken].includes(operator);
    }
    return parent?.kind === k.CallExpression && textOf(mod, (parent as Ast.CallExpression).expression) === 'Object.is' &&
      (parent as Ast.CallExpression).arguments.some((argument) => same(argument, node));
  });
}

/**
 * A parameter whose schema data its function gets as fragments of its members (`row: Pick<Todo, 'text' | 'author'>`,
 * `props: { todo: Todo }`, a prop so typed taken out of the props, see `memberSlotsOf`), handed whole to a package's code
 * (`get(row, 'author.name')`, `pick`, a table's rows): what that code reads below a member is in no member's fragment,
 * and was missing at run time with nothing said. Said here, TACTIQL1007; read by member (`row.author.name`) it is
 * followed (see `memberHandOut`).
 */
function memberHandedOut(mod: ModuleAnalysis, input: Input, context: SinkContext): boolean {
  const { node } = context;
  const found = context.fn ? undefined : memberHandOut(mod, input, node);
  if (!found) return false;
  reportMemberHandedOut(mod, found.at, found.members, isCallLike(mod, node) ? `${shortText(mod, node.expression)}()` : `<${shortText(mod, node.tagName)}>`);
  return true;
}

/**
 * Whether a function of this module spreads a parameter whole (`{...props}`), by its name, as the attributes of a
 * package's element (`tagComponent`), where `spreadPassThrough` says what it cannot see of it.
 */
function spreadsParameter(mod: ModuleAnalysis, fn: FnNode, index: number): boolean {
  const k = mod.kind;
  const name = fn.parameters[index]?.name;
  if (!fn.body || name?.kind !== k.Identifier || fn.getSourceFile().fileName !== mod.file) return false;
  const text = (name as Ast.Identifier).text;
  let found = false;
  const visit = (node: Ast.Node): void => {
    if (found) return;
    if (node.kind === k.JsxSpreadAttribute &&
      skipOuter(mod, (node as Ast.JsxSpreadAttribute).expression).kind === k.Identifier &&
      (skipOuter(mod, (node as Ast.JsxSpreadAttribute).expression) as Ast.Identifier).text === text &&
      packageCode(mod, node.parent.parent as CallLike)) {
      found = true;
      return;
    }
    node.forEachChild(visit);
  };
  visit(fn.body);
  return found;
}

/**
 * Schema data handed to code outside the project at a position whose declared type is built from a type parameter
 * `T` of the signature the call resolves to (`sortBy<T>(collection: List<T>, ...iteratees)`, `useReactTable<TData>({
 * data: TData[], columns })`): the library's own types say it does not know the fields, so it reaches them only through
 * what the same call hands it in terms of `T`. A function there is called with the data (followed as any callback);
 * a string at a key position of `T` names a field (a dotted one a path), selected on the data: `T` or a type parameter
 * tied to it through a type alias (`TPath` of `GetFieldType<TObject, TPath>`), `keyof T`, an alias applied to `T`
 * (`ListIteratee<T>`, `DeepKeys<TData>`), a list of those; an object literal whose type maps over `T` names its keys.
 * A string there whose value is not known until the program runs is TACTIQL1013. True when the input is at such a
 * position (then nothing else selects on it here); false when it is not, for `sink`.
 */
/**
 * Data at a position of a call out of sight typed by its own type parameters, each constrained to an object type that
 * names fields (`<T extends { done: boolean }>(rows: readonly T[])`, `<T extends { text: string; author?: { todos?: T[] } }>`):
 * selected as the position typed by the constraints themselves is (see `selectExpected`, which reads a type parameter
 * as its constraint, inside the constraint too). A type parameter constrained to nothing that names a field (`object`,
 * `{}`, `unknown`, an index signature alone, a union) leaves the position as it was.
 */
export function constraintFields(mod: ModuleAnalysis, at: readonly Sync.Type[], own: readonly number[], targets: readonly Target[], site: Ast.Node, context: SinkContext): void {
  const { TypeFlags, ObjectFlags } = mod.host.backend.sync;
  const found = new Map<number, Sync.Type>();
  const visit = (type: Sync.Type, depth: number): void => {
    if (depth > 6) return;
    if (type.isTypeParameter()) {
      if (own.includes(type.id)) found.set(type.id, type);
      return;
    }
    if (type.flags & TypeFlags.UnionOrIntersection) {
      for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) visit(member, depth + 1);
    } else if (type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
      for (const argument of mod.facts.typeArguments(type)) visit(argument, depth + 1);
    }
  };
  for (const type of at) visit(type, 0);
  if (!found.size) return;
  // (Named in an intersection or a union too: `Base & { text: string }`, `{ done: boolean } | { text: string }`. A union
  // one of whose members names nothing, or is a list, `Record<string, X> | readonly X[]`, is not: see AP-b's rule. A member
  // no row can be, `undefined`, a string, a function with no fields, is passed over: `{ done: boolean } | undefined`.)
  const noRow = (type: Sync.Type) => !!(type.flags & (TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void | TypeFlags.StringLike |
    TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike)) || (!!(type.flags & TypeFlags.Object) &&
    !mod.checker.getPropertiesOfType(type).length && mod.checker.getSignaturesOfType(type, mod.host.backend.sync.SignatureKind.Call).length > 0);
  const names = (type: Sync.Type, depth: number): boolean => {
    if (type.flags & TypeFlags.Object) {
      return !(depth && (mod.facts.isArray(type) || mod.checker.isTupleType(type))) && mod.checker.getPropertiesOfType(type).length > 0;
    }
    if (depth >= 4) return false;
    if (type.flags & TypeFlags.Union) {
      const members = (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => !noRow(member));
      return members.length > 0 && members.every((member) => names(member, depth + 1));
    }
    return !!(type.flags & TypeFlags.Intersection) && (type as Sync.UnionOrIntersectionType).getTypes().some((member) => names(member, depth + 1));
  };
  for (const parameter of found.values()) {
    const constraint = mod.checker.getBaseConstraintOfType(parameter);
    if (!constraint || constraint.id === parameter.id || !names(constraint, 0)) return;
  }
  const unseen = unseenAt(mod, context);
  for (const type of at) selectExpected(mod, targets, type, site, unseen, 0);
}

/**
 * Rows put into a package's object the compiler follows (`fuse.add(todo)`, `fuse.setCollection(todos)` on
 * `const fuse = new Fuse(rows, { keys: ['text'] })`): the package reads of them what it reads of the rows it was made of,
 * by the keys the call that made it names. That call's keys (`libraryKeys`), selected on what is put in.
 */
function filledKeys(mod: ModuleAnalysis, input: Input, context: SinkContext): void {
  const k = mod.kind;
  if (input.name !== undefined || input.nested?.length || input.held || context.node.kind !== k.CallExpression) return;
  const callee = skipOuter(mod, (context.node as Ast.CallExpression).expression);
  if (callee.kind !== k.PropertyAccessExpression) return;
  const arg = (context.node as Ast.CallExpression).arguments[input.index];
  if (!arg) return;
  // (Recorded where what holds the object is resolved.)
  let root: Ast.Node = skipOuter(mod, (callee as Ast.PropertyAccessExpression).expression);
  while (root.kind === k.PropertyAccessExpression) root = skipOuter(mod, (root as Ast.PropertyAccessExpression).expression);
  if (root.kind === k.Identifier) resolve(mod, root);
  const madeBy = mod.packageFills.get(keyOf(arg));
  if (!madeBy) return;
  const made = makingCall(mod, madeBy);
  if (made.kind !== k.CallExpression && made.kind !== k.NewExpression) return;
  const given = arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg;
  const value = resolve(mod, given);
  if (value === CYCLE || !value.targets.length) return;
  // The rows it was made of: the argument typed by what it holds (`docs` of `new Fuse(docs, options)`).
  const held = mod.facts.typeArguments(withoutNullish(mod, typeAt(mod, made)));
  const args = (made as Ast.CallExpression).arguments ?? [];
  const index = args.findIndex((each) => {
    const expected = mod.checker.getContextualType(each as Ast.Expression);
    return !!expected && takesIn(mod, expected, held, true, 0) === 'direct';
  });
  // (Made of none, `new MiniSearch<Todo>({ fields: ['text'] })`: its options, typed by what it holds, are walked whole.)
  if (index < 0 && !args.length) return;
  libraryKeys(mod, { index: Math.max(index, 0), name: undefined, expression: index < 0 ? made : args[index]!, spread: false,
    held: { targets: value.targets, type: typeAt(mod, given), text: shortText(mod, given) } }, { node: made as CallLike, fn: undefined, entry: undefined });
}

/**
 * Whether an object a library gives back holds the data it was handed and gives it back (lodash's `_(todo)`, whose
 * `value()` returns the todo): a method that takes no arguments and returns data of the same schema types, or a list of it.
 */
export function givesDataBack(mod: ModuleAnalysis, type: Sync.Type, typenames: readonly string[]): boolean {
  const dataOf = (returned: Sync.Type): readonly string[] => {
    let item = withoutNullish(mod, returned);
    if (mod.facts.isList(item)) item = withoutNullish(mod, listItemTypes(mod, item)[0] ?? item);
    return mod.facts.direct(item);
  };
  return mod.checker.getPropertiesOfType(type).some((property) =>
    mod.facts.callSignaturesOf(withoutNullish(mod, mod.checker.getTypeOfSymbol(property))).some((signature) => {
      if (signature.parameters.length) return false;
      const data = dataOf(mod.checker.getReturnTypeOfSignature(signature));
      return data.length > 0 && data.length === typenames.length && data.every((typename) => typenames.includes(typename));
    }));
}

/**
 * A method called on a library's wrapper kept in a const (`const wrapped = _.chain(todos)`) or in a member of an object a
 * const holds (`const state = { items: _.chain(todos) }`) that names fields by a literal: a string, a list of them or an
 * object written in the call, at a parameter typed by a type parameter or as a property name (lodash's `map('text')`).
 */
export function keptWrapperKeys(mod: ModuleAnalysis, wrapper: Ast.Node): Ast.CallExpression | undefined {
  const k = mod.kind;
  let held: Ast.Node = wrapper;
  while (held.parent && isWrapper(mod, held.parent)) held = held.parent;
  const holder = held.parent;
  // The expressions that reach the wrapper: the const's name, or `state.items` of the const that holds the object.
  const reaching: Ast.Node[] = [];
  if (holder?.kind === k.VariableDeclaration && same((holder as Ast.VariableDeclaration).initializer, held) && (holder as Ast.VariableDeclaration).name.kind === k.Identifier &&
    isConstName(mod, (holder as Ast.VariableDeclaration).name)) {
    reaching.push(...usesOf(mod, (holder as Ast.VariableDeclaration).name as Ast.Identifier));
  } else if (holder?.kind === k.PropertyAssignment && same((holder as Ast.PropertyAssignment).initializer, held)) {
    const member = nameOfProperty(mod, (holder as Ast.PropertyAssignment).name);
    let object: Ast.Node = holder.parent!;
    while (object.parent && isWrapper(mod, object.parent)) object = object.parent;
    const declaration = object.parent;
    if (member !== undefined && declaration?.kind === k.VariableDeclaration && same((declaration as Ast.VariableDeclaration).initializer, object) &&
      (declaration as Ast.VariableDeclaration).name.kind === k.Identifier && isConstName(mod, (declaration as Ast.VariableDeclaration).name)) {
      for (const use of usesOf(mod, (declaration as Ast.VariableDeclaration).name as Ast.Identifier)) {
        const access = use.parent;
        if (access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, use) && (access as Ast.PropertyAccessExpression).name.text === member) reaching.push(access);
      }
    }
  }
  const { TypeFlags } = mod.host.backend.sync;
  const keyPlace = (type: Sync.Type): boolean => unionMembers(mod, [type]).some((member) => {
    const item = mod.facts.isList(member) ? listItemTypes(mod, member)[0] ?? member : member;
    return unionMembers(mod, [item]).some((each) => each.isTypeParameter()) ||
      (unionMembers(mod, [item]).some((each) => !!(each.flags & TypeFlags.String)) && unionMembers(mod, [item]).some((each) => !!(each.flags & TypeFlags.Number)) &&
        unionMembers(mod, [item]).some((each) => !!(each.flags & TypeFlags.ESSymbol)));
  });
  for (const at of reaching) {
    let access = at.parent;
    while (access && (access.kind === k.ParenthesizedExpression || access.kind === k.NonNullExpression)) access = access.parent;
    const method = access?.parent;
    if (access?.kind !== k.PropertyAccessExpression || method?.kind !== k.CallExpression || !same((method as Ast.CallExpression).expression, access)) continue;
    // Each overload of the method: a plain string where another takes a key there (`map(iteratee: string)` beside
    // `map<K extends keyof T>(key: K)`) names one too; a method with none (`search(query: string)`) names no field.
    const overloads = mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, (method as Ast.CallExpression).expression)));
    const named = (method as Ast.CallExpression).arguments.some((argument, index) => {
      const value = skipOuter(mod, argument);
      const literal = literalKey(mod, value) !== undefined || value.kind === k.ObjectLiteralExpression || (value.kind === k.ArrayLiteralExpression &&
        (value as Ast.ArrayLiteralExpression).elements.length > 0 && (value as Ast.ArrayLiteralExpression).elements.every((element) => literalKey(mod, element) !== undefined));
      return literal && overloads.some((overload) => {
        const declaration = overload.declaration?.resolve();
        const declared = declaration ? mod.facts.declaredSignature(declaration) : overload;
        return index < declared.parameters.length && keyPlace(mod.facts.parameterType(declared, index));
      });
    });
    if (named) return method as Ast.CallExpression;
  }
  return undefined;
}

