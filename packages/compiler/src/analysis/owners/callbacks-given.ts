/**
 * Which functions given to a call are called with schema data and so own a fragment (`callbackAt`).
 */
import type { Callback, CallLike, FnNode } from '../analysis-types.ts';
import { ELEMENT, REPORTED } from '../analyze-tables.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { objectProperties, spreadObject } from '../spreads/returned-items.ts';
import { isCallLike, isFunctionLiteral, isWrapper, skipOuter, textOf } from '../syntax-helpers.ts';
import { jsxAttributes, jsxChildren } from '../spreads/held-values.ts';
import { isConstName } from '../bindings/assignments.ts';
import { mutatedList } from '../spreads/list-writes.ts';
import { prefetchTypes, signatureOf, symbolAt, symbolReferences, typeAt } from '../checker-access.ts';
import { carriedAt, parameterDataType } from './parameter-types.ts';
import { heldTypenames, inGeneric, mentionsTypeParameter } from '../resolution/loose-values.ts';
import { constraintOf, expectedAt, expectedAtPath, withoutNullish } from '../callbacks/expected-types.ts';
import { listItemTypes } from '../packages/row-types.ts';
import { pagesOf, watchOf } from '../operations/definition-operations.ts';
import { refetchFromOf } from '../operations/pages-operations.ts';
import { actionName, calleeFunction } from '../spreads/actions.ts';
import { reportAddedMember } from '../queries-as-signals.ts';
import { calleeText, isGenericData, recordSlots, returnSources } from './record-slots.ts';
import { isArrayCallback } from '../hoisting/page-parameters.ts';
import { resolve } from '../resolution/traced-values.ts';
import { sealedHelper } from '../resolution/resolved-calls.ts';
import { pickHint, shortText } from '../provenance.ts';

/** A function a call or element may call: one written in place (an arrow, a function expression) or a method of an object literal. */
export type CallbackFn = Ast.ArrowFunction | Ast.FunctionExpression | Ast.MethodDeclaration;

// ---------------------------------------------------------------------------
// Phase 1: which functions own fragments
// ---------------------------------------------------------------------------

/**
 * Where a function literal handed to a call or JSX element (`todos.map(cb)`,
 * `renderItem={cb}`, a function as children) is called from. Undefined when it is
 * not handed over that way.
 */
export function callbackSite(mod: ModuleAnalysis, fn: FnNode, which?: number): {
  node: CallLike; index: number; name: string | undefined; path: readonly string[]; siblings: Ast.Node[]; receiver: Ast.Node | undefined;
  /** Passed by the name of the `const` that holds it (`todos.map(render)`). */
  named?: true;
  /** The `const` of lists or objects that holds it is passed this many times (`which` picks one; see `callbackOfUncached`). */
  uses?: number;
} | undefined {
  const k = mod.kind;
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
  if (objectMethod(mod, fn)) {
    const name = nameOfProperty(mod, fn.name);
    if (name === undefined) return undefined;
    own = [...(objectProperties(mod, parent) ?? [])].filter(([other]) => other !== name).map(([, value]) => value);
    path.push(name);
    node = parent;
    parent = node.parent;
    if (!parent) return undefined;
  }
  for (let depth = 0; depth < 8; depth++) {
    if (parent.kind === k.PropertyAssignment && parent.parent?.kind === k.ObjectLiteralExpression &&
        same((parent as Ast.PropertyAssignment).initializer, node)) {
      const literal = parent.parent as Ast.ObjectLiteralExpression;
      const name = nameOfProperty(mod, (parent as Ast.PropertyAssignment).name);
      if (name === undefined) return undefined;
      if (!path.length) own = [...(objectProperties(mod, literal) ?? [])].filter(([other]) => other !== name).map(([, value]) => value);
      path.unshift(name);
      node = literal;
    } else if (parent.kind === k.ArrayLiteralExpression && (path.length || (!!parent.parent && (isCallLike(mod, parent.parent) ||
      (parent.parent.kind === k.PropertyAssignment && same((parent.parent as Ast.PropertyAssignment).initializer, parent)))))) {
      // (Or an element of a list handed to a call itself: remeda's `sortBy(todos, [(todo) => todo.text, 'desc'])`; or of a
      // list in an object handed to it: match-sorter's `{ keys: ['text', (todo) => todo.author.name] }`.)
      path.unshift(ELEMENT);
      node = parent;
    } else if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node)) {
      const passed = passedUses(mod, parent as Ast.VariableDeclaration);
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
    if (!isCallLike(mod, call)) return undefined;
    const args = call.arguments ?? [];
    const index = args.findIndex((arg) => same(arg, argument));
    if (index < 0) return undefined;
    const callee = skipOuter(mod, call.expression);
    const receiver =
      callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression
        ? (callee as Ast.PropertyAccessExpression).expression
        : undefined;
    const siblings = [...own, ...args.filter((arg) => !same(arg, argument) && arg.kind !== k.SpreadElement)];
    return { node: call, index, name: path[0], path, siblings, receiver, ...(named ? { named: true as const } : {}), ...(uses ? { uses } : {}) };
  };
  if (isCallLike(mod, parent)) return fromCall(parent, node);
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
  const attributes = jsxAttributes(mod, element);
  for (const attribute of element.attributes.properties) {
    if (attribute.kind === k.JsxSpreadAttribute) {
      for (const [other, value] of spreadObject(mod, (attribute as Ast.JsxSpreadAttribute).expression) ?? []) props.set(other, value);
      continue;
    }
    const written = attribute.kind === k.JsxAttribute && (attribute as Ast.JsxAttribute).name.kind === k.Identifier ? ((attribute as Ast.JsxAttribute).name as Ast.Identifier).text : undefined;
    const value = written === undefined ? undefined : attributes.get(written);
    if (written !== undefined && value) props.set(written, value);
  }
  const siblings = [...own, ...[...props].filter(([other]) => other !== name).map(([, value]) => value)];
  if (name !== 'children') siblings.push(...jsxChildren(mod, element));
  return { node: element, index: 0, name, path: [name, ...path], siblings, receiver: undefined, ...(named ? { named: true as const } : {}), ...(uses ? { uses } : {}) };
}

/**
 * Where a `const` is passed, when every use of it besides its declaration is passed as
 * an argument or a JSX attribute, directly. Undefined otherwise, or when it is changed.
 */
function passedUses(mod: ModuleAnalysis, variable: Ast.VariableDeclaration): Ast.Node[] | undefined {
  const k = mod.kind;
  if (variable.name.kind !== k.Identifier || !isConstName(mod, variable.name) || mutatedList(mod, variable)) return undefined;
  const symbol = symbolAt(mod, variable.name);
  if (!symbol) return undefined;
  const uses = symbolReferences(mod, symbol)
    .map((handle) => handle.resolve())
    .filter((reference) => !reference || !same(reference, variable.name));
  if (!uses.length) return undefined;
  const out: Ast.Node[] = [];
  for (const reference of uses) {
    if (!reference) return undefined;
    let use: Ast.Node = reference;
    while (use.parent && (use.parent.kind === k.ParenthesizedExpression || use.parent.kind === k.AsExpression || use.parent.kind === k.SatisfiesExpression)) use = use.parent;
    const parent = use.parent;
    if (parent && isCallLike(mod, parent) && (parent.arguments ?? []).some((arg) => same(arg, use))) out.push(use);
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
export function annotatedRowsOf(mod: ModuleAnalysis, fn: CallbackFn, site: { node: CallLike; path: readonly string[] }): Ast.Node | undefined {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  if (site.path.length !== 1 || (site.node.kind !== k.JsxOpeningElement && site.node.kind !== k.JsxSelfClosingElement)) return undefined;
  const schema = (parameter: Ast.ParameterDeclaration) => carriedAt(mod, parameter).length > 0 || heldTypenames(mod, typeAt(mod, parameter)).length > 0;
  const taking = fn.parameters.filter(schema);
  if (taking.length !== 1 || !taking[0]!.type) return undefined;
  const annotated = withoutNullish(mod, typeAt(mod, taking[0]!));
  const fits = (item: Sync.Type) => mod.checker.isTypeAssignableTo(item, annotated) ||
    mod.checker.getPropertiesOfType(annotated).some((property) => {
      const member = mod.facts.propertyType(annotated, property.name);
      return !!member && !(member.flags & (TypeFlags.Any | TypeFlags.Unknown)) && mod.facts.direct(withoutNullish(mod, member)).length > 0 &&
        mod.checker.isTypeAssignableTo(item, withoutNullish(mod, member));
    });
  let opening: Ast.Node | undefined = site.node;
  for (let depth = 0; depth < 3 && opening; depth++) {
    if (isExternalCallLike(mod, opening as CallLike)) {
      for (const attribute of (opening as Ast.JsxOpeningLikeElement).attributes.properties) {
        const value = attribute.kind === k.JsxAttribute ? (attribute as Ast.JsxAttribute).initializer : undefined;
        const expression = value?.kind === k.JsxExpression ? (value as Ast.JsxExpression).expression : undefined;
        if (!expression || (expression.pos <= fn.pos && fn.end <= expression.end) || !carriedAt(mod, expression).length) continue;
        const type = withoutNullish(mod, typeAt(mod, expression));
        const item = mod.facts.isList(type) ? listItemTypes(mod, type)[0] : undefined;
        if (item && fits(withoutNullish(mod, item))) return expression;
      }
    }
    // The element whose children it is among, through JSX alone.
    const element: Ast.Node | undefined = opening.kind === k.JsxOpeningElement ? opening.parent : opening;
    opening = element?.parent?.kind === k.JsxElement ? (element.parent as Ast.JsxElement).openingElement : undefined;
  }
  return undefined;
}

/** A function as written with `parameter` typed `type` (`(row: Todo) => row.text`), whatever it was typed, or its head alone when it is long. */
export function typedParameter(mod: ModuleAnalysis, fn: Ast.ArrowFunction | Ast.FunctionExpression, parameter: Ast.ParameterDeclaration, type: string): string {
  const start = fn.getStart(mod.sourceFile);
  const source = textOf(mod, fn);
  const name = textOf(mod, parameter.name);
  const from = parameter.name.getStart(mod.sourceFile) - start;
  const to = (parameter.type ?? parameter.name).end - start;
  const bare = fn.kind === mod.kind.ArrowFunction && !source.slice(0, from).includes('(');
  const whole = bare ? `${source.slice(0, from)}(${name}: ${type})${source.slice(to)}` : `${source.slice(0, from)}${name}: ${type}${source.slice(to)}`;
  return whole.length <= 80 && !whole.includes('\n') ? whole : `(${name}: ${type}) => ...`;
}

/** A call or JSX element whose callee is declared outside the project, or cannot be told. */
export function isExternalCallLike(mod: ModuleAnalysis, node: CallLike): boolean {
  const declaration = signatureOf(mod, node).declaration;
  // The generated schema module only hands out what the runtime received.
  return !declaration || isExternalPath(declaration.path) || declaration.path === mod.host.generatedPath;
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
export function callbackOf(mod: ModuleAnalysis, fn: FnNode): Callback | undefined {
  if (!isFunctionLiteral(mod, fn) && !objectMethod(mod, fn)) return undefined;
  const key = keyOf(fn);
  const known = mod.callbacks.get(key);
  if (known !== undefined) return known ?? undefined;
  const callback = callbackOfUncached(mod, fn);
  mod.callbacks.set(key, callback ?? null);
  return callback;
}

/** A method of an object literal, with a body: handed on with its object as a function in a property is. */
function objectMethod(mod: ModuleAnalysis, fn: Ast.Node): fn is Ast.MethodDeclaration {
  return fn.kind === mod.kind.MethodDeclaration && fn.parent?.kind === mod.kind.ObjectLiteralExpression && !!(fn as Ast.MethodDeclaration).body;
}

function callbackOfUncached(mod: ModuleAnalysis, fn: CallbackFn): Callback | undefined {
  // The functions of `startPages()` get their data from its operation (see `resolveParameter`).
  if (pagesOf(mod, fn) || watchOf(mod, fn) || refetchFromOf(mod, fn)) return undefined;
  // `const [run] = useAction(fn)`: `fn` is called through `run`, as a named function is.
  if (actionName(mod, fn)) return undefined;
  const found = callbackSite(mod, fn);
  if (!found) return undefined;
  // A list or object of functions passed several times (`renderTable(todos, columns)` twice): its functions are called
  // at each with what is passed alongside there, so they read the data of every one.
  if (found.uses) {
    // (A call that gives it no schema data, `decide(result, ...)` of an object of plain helpers, says nothing, as for one use.)
    const each: Callback[] = [];
    for (let which = 0; which < found.uses; which++) {
      const site = which ? callbackSite(mod, fn, which) : found;
      const callback = site && callbackAt(mod, fn, site);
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
  const callback = callbackAt(mod, fn, found);
  // A function passed by the name of its `const` (`edges.map(render)`) is followed like
  // one written there only when its data comes from what is passed alongside; otherwise
  // it owns a fragment, as a named function does.
  return found.named && !callback?.sources ? undefined : callback;
}

function callbackAt(mod: ModuleAnalysis, fn: CallbackFn, found: NonNullable<ReturnType<typeof callbackSite>>): Callback | undefined {
  prefetchTypes(mod, [...found.siblings, ...fn.parameters]);
  // Handed to a member the project adds to a library type (`todos.mine((todo) => ...)`): what it calls it with is not seen.
  const added = found.node.kind === mod.kind.CallExpression ? skipOuter(mod, (found.node as Ast.CallExpression).expression) : undefined;
  if (added?.kind === mod.kind.PropertyAccessExpression && reportAddedMember(mod, added as Ast.PropertyAccessExpression)) return { why: REPORTED };
  // A function passed alongside (`make={() => todo}`) passes on what it returns.
  const siblings = returnSources(mod, found.siblings);
  const site = { ...found, siblings: typeof siblings === 'string' ? [] : siblings };
  const inputs = [...(site.receiver ? [site.receiver] : []), ...site.siblings];
  prefetchTypes(mod, inputs);
  const carrying = (node: Ast.Node) => carriedAt(mod, node).length > 0;
  const unseen = () => (typeof siblings === 'string' && fn.parameters.some((parameter) => carrying(parameter)) ? { why: siblings } : undefined);

  // A project component wrapped by a library (`memo(function Row() { ... })`) is that component.
  if (isExternalCallLike(mod, site.node) && !calleeFunction(mod, site.node)) {
    // A list of objects around the data (`Object.values({ a: { todo } })`) hands its items' data on too.
    const holding = (node: Ast.Node) => carrying(node) || heldTypenames(mod, typeAt(mod, node)).length > 0;
    // (An array method of a list of objects the code makes, `page`, hands its items on itself: see `resolveParameter`.)
    // In a generic function, a list it is given (`a.map((item) => ...)` of `a: readonly A[]`) holds whatever the caller passes.
    const given = (node: Ast.Node) => isArrayCallback(mod, fn) && inGeneric(mod, node) && mentionsTypeParameter(mod, typeAt(mod, node), 0) && !!resolve(mod, node).param;
    // (A helper no code hands data to, `column.display({ cell })`, calls nothing with data: see `sealedHelper`.)
    const sources = site.receiver && !sealedHelper(mod, site.receiver) && (carrying(site.receiver) || (holding(site.receiver) && !(isArrayCallback(mod, fn) && resolve(mod, site.receiver).page)) || given(site.receiver))
      ? [site.receiver]
      : [];
    // A parameter the library types as what it is given (`(item: T) => K` with `items: Iterable<T>`) gets that, typed
    // where it is written too (`Object.groupBy(todos, (todo: Todo) => ...)`; was: no source, and what it read not fetched).
    const declared = () => {
      if (site.name !== undefined || site.path.length) return false;
      const callable = expectedAt(mod, { node: site.node, fn: undefined, entry: undefined }, site.index, undefined, fn);
      return !!callable && mod.facts.callSignaturesOf(withoutNullish(mod, callable)).some((signature) =>
        fn.parameters.every((parameter, index) => !parameter.type || isGenericData(mod, mod.facts.parameterType(signature, index))));
    };
    if (fn.parameters.some((parameter) => !parameter.type) || (fn.parameters.length && declared())) {
      const why = unseen();
      if (why) return why;
      sources.push(...site.siblings.filter(holding));
    }
    // A prop of a package's element, or of one of its children, whose parameter the app types as a row of what the
    // element is given (`<Column body={(issue: Issue) => ...} />` in `<DataTable value={rows}>`): called with a row.
    const rows = sources.length ? undefined : annotatedRowsOf(mod, fn, site);
    if (rows) sources.push(rows);
    return sources.length ? { sources } : undefined;
  }

  // Parameters that get schema data, as a whole or as properties of an object.
  // (A parameter typed by the fields it reads, given schema data there, receives it: see `parameterDataType`.)
  const receiving = fn.parameters
    .map((parameter, index) => {
      const type = parameterDataType(mod, fn, parameter);
      return { parameter, index, slots: mod.facts.carried(type).length ? undefined : recordSlots(mod, type) };
    })
    .filter(({ slots }) => !slots || slots.length);
  if (!receiving.length) return undefined;

  const target = calleeFunction(mod, site.node);
  const declared = expectedAtPath(mod, { node: site.node, fn: target, entry: undefined }, site.index, site.path, fn);
  const callable = declared && constraintOf(mod, withoutNullish(mod, declared));
  if (!callable || callable.flags & mod.host.backend.sync.TypeFlags.TypeParameter) return undefined;
  const signatures = mod.facts.callSignaturesOf(callable);
  if (!signatures.length) return undefined;

  const callee = calleeText(mod, site.node);
  let fixedCount = 0;
  let first: { parameter: Ast.ParameterDeclaration; fixed: string | true; expected: Sync.Type } | undefined;
  for (const { parameter, index, slots } of receiving) {
    for (const signature of signatures) {
      const expected = mod.facts.parameterType(signature, index);
      const names = slots?.map((slot) => slot.name);
      const fixed = names
        ? !isGenericData(mod, expected) && names.find((name) => {
            const property = mod.facts.propertyType(withoutNullish(mod, expected), name);
            return !property || !isGenericData(mod, property);
          })
        : !isGenericData(mod, expected);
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
    const what = typeof fixed === 'string' ? `"${fixed}" of "${textOf(mod, parameter.name)}"` : `"${textOf(mod, parameter.name)}"`;
    return {
      why: target
        ? `"${callee}" declares ${what} as ${mod.checker.typeToString(expected)}, and the other parameters of this function as type parameters, ` +
          `which it can only fill with data given to it here. Declare all of them with their types, or all of them generic`
        : `"${callee}" declares ${what} as ${mod.checker.typeToString(expected)}, and its code is out of sight, so it may call this function ` +
          `with such data from anywhere. Call a function of this project whose code the compiler can see, declare only the fields this ` +
          `function reads (${pickHint(mod, mod.facts.direct(withoutNullish(mod, expected))[0])}, with each field it reads in place of <field>: ` +
          `those are selected where "${callee}" calls it), ` +
          `or make "${callee}" generic in it (<T>(items: T[], render: (item: T) => ...)) so it can only pass on data given to it here`,
    };
  }
  const why = unseen();
  if (why) return why;
  const sources = inputs.filter(carrying);
  if (!sources.length) {
    // `new Table<Todo>([{ cell: (todo) => todo.text }])`, `table.render(todos)`: functions kept in an instance to call later.
    if (site.node.kind === mod.kind.NewExpression && !isExternalPath(signatureOf(mod, site.node).declaration?.path ?? '/node_modules/')) {
      return {
        why: `"${callee}" keeps the functions its constructor is given and calls them later, with data the compiler does not follow from that ` +
          `call back to this one. Hand the data and the functions to the same call: a method that takes both ` +
          `(\`render(rows: readonly Row[], columns: Column<Row>[])\`), or a function (\`renderTable(todos, columns)\`)`,
      };
    }
    // `compose(f, g)` handed on, `todos.map(compose(...))`: given only functions, it returns one made of them, and that one
    // gets the data where it is called, which the compiler does not follow back to these functions. No data can be passed
    // to the same call: the fix is the made function written out where it is called.
    const composed = composedCall(mod, site.node);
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
function composedCall(mod: ModuleAnalysis, node: Ast.Node): { at: string | undefined } | undefined {
  const k = mod.kind;
  if (node.kind !== k.CallExpression) return undefined;
  const call = node as Ast.CallExpression;
  if (!call.arguments.length || call.arguments.some((argument) => argument.kind === k.SpreadElement ||
    !mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, argument))).length)) return undefined;
  if (!mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, call))).length) return undefined;
  let outer: Ast.Node = call;
  while (outer.parent && isWrapper(mod, outer.parent)) outer = outer.parent;
  const parent = outer.parent;
  const at = parent?.kind === k.CallExpression && (parent as Ast.CallExpression).arguments.some((argument) => same(argument, outer))
    ? `${shortText(mod, (parent as Ast.CallExpression).expression)}(...)` : undefined;
  return { at };
}

