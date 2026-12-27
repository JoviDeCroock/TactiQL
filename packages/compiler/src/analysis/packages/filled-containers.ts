/**
 * Data put into a list, Map, Set, record or object made before (`rows.push(todo)`, `byId.set(id, todo)`): what is read
 * of the container is read of the data put in, or the put is said.
 */
import { basename } from 'node:path';
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { FILLER_CALLS, FILLERS, ITEM_CALLBACKS, SAME_ITEMS } from '../builtins.ts';
import { codes, type Diagnostic } from '../../diagnostics/diagnostics.ts';
import { dataProps, elementPropReads, type ElementPropRead } from '../element-props.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { constraintOf } from '../callbacks/expected-types.ts';
import { anyStands } from './any-places.ts';
import { typeUnderAny } from './element-under-any.ts';
import { usesOf } from '../argument-sites.ts';
import { isAssignment, isConstName, writesOf } from '../bindings/assignments.ts';
import { resultUnused } from '../places/defaults.ts';
import { importNote } from '../spreads/handed-functions.ts';
import { looselyTyped } from './loose-places.ts';
import { putInLoose } from './loose-containers.ts';
import { assignOnto, isLoose, isReduceAccumulator, lodashCall, mergesOnto } from './selected-types.ts';
import { declarationOf, symbolReferences, typeAt, withoutNullishType } from '../checker-access.ts';
import { shortText } from '../provenance.ts';
import { calleeMember, diagnosticAt, isFnNode, isFunctionLiteral, isWrapper, propertyPath, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { mayHoldSchema } from '../callbacks/passed-through.ts';
import { sink } from './sinks.ts';
import { holdsSchema, isContainer, isContainerType, isRecordType, putsOf, skipOuterUp } from '../bindings/container-puts.ts';
import { functionsRun } from '../callbacks/bound-callbacks.ts';
import { heldTypenames } from '../resolution/loose-values.ts';
import { functionName, nameOfProperty } from '../module-syntax.ts';
import { isFillableType } from '../bindings/list-fills.ts';
import { isListValue } from '../resolution/member-types.ts';
import { hookName, stateHook } from '../returns/settled-bindings.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { isNullish } from '../contexts/context-readers.ts';
import { reducerSite } from '../bindings/reducers.ts';
import { importedFrom } from '../callbacks/unseen-code.ts';
import { calleeBodies } from '../fragment-arguments.ts';

export function isLooseList(mod: ModuleAnalysis, expected: Sync.Type): boolean {
  const type = mod.checker.getNonNullableType(constraintOf(mod, expected));
  if (!mod.facts.isArray(type)) return false;
  const [item] = mod.facts.typeArguments(type);
  return !!item && isLoose(mod, item);
}

/**
 * Whether a type is a Map, Set or WeakMap of the language whose values say nothing of what is read of them (`any`,
 * `unknown`, `object`): a place that reads what it holds as anything. (Keys, and what a WeakSet holds, are compared.)
 */
export function looseContainer(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  if (!(type.flags & TypeFlags.Object)) return false;
  const name = type.getSymbol()?.name ?? '';
  const held = /^(Readonly)?Map$|^WeakMap$/.test(name) ? mod.facts.typeArguments(type)[1] : /^(Readonly)?Set$/.test(name) ? mod.facts.typeArguments(type)[0] : undefined;
  return !!held && saysNothing(mod, held);
}

/** Whether a type says nothing of what is read of a value of it: `any`, `unknown` or `object` (also with null). */
export function saysNothing(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  return !!(constraintOf(mod, withoutNull(mod, type)).flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive));
}

/** A union without its `null` and `undefined` (`object | null`); any other type as it is (not `unknown` made `{}`). */
export function withoutNull(mod: ModuleAnalysis, type: Sync.Type): Sync.Type {
  return type.flags & mod.host.backend.sync.TypeFlags.Union ? withoutNullishType(mod, type) : type;
}

/**
 * `cache.set(todo.id, todo)`, `seen.add(todo)`, `rows.push(todo)` into a Map, Set or list of the language whose values
 * are typed so they say nothing of what is read of them (`Map<string, unknown>`, `object[]`, `Set<any>`): handed to
 * `sink` as a place typed so, as a member of that type is. A container this module makes and fills is followed instead
 * (see `withFills`). A key, and what a WeakSet holds, are compared, not read.
 */
export function putIntoContainer(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression): void {
  if (call.kind === mod.kind.CallExpression && mergesOnto(mod, call as Ast.CallExpression)) {
    assignOnto(mod, call as Ast.CallExpression);
    return;
  }
  // lodash's `fill(rows, todo)` puts it into a list that is there already, as `rows.fill(todo)` does. (Into one made in
  // the call, `fill(Array(3), todo)`: read of what it gives back.)
  if (call.kind === mod.kind.CallExpression && call.arguments && call.arguments.length > 1 && chainStart(mod, call.arguments[0]!).kind === mod.kind.Identifier &&
    lodashCall(mod, call as Ast.CallExpression) === 'fill' && holdsSchema(mod, call.arguments[1]!)) {
    reportPutElsewhere(mod, call.arguments[1]!, call.arguments[0]!, shortText(mod, call));
    return;
  }
  if (call.kind === mod.kind.NewExpression) {
    // `new Map<string, unknown>([[todo.id, todo]])`, `new Set<object>(todos)`, `new Map<object, number>([[todo, 1]])`:
    // what it is made with is put in. (A WeakMap's keys cannot be listed: only its values are read back.)
    if (!call.arguments?.length || !/^(Weak)?Map$|^Set$/.test(textOf(mod, skipOuter(mod, call.expression)))) return;
    const made = withoutNull(mod, typeAt(mod, call));
    const name = made.getSymbol()?.name ?? '';
    const held = mod.facts.typeArguments(made);
    const slots = name === 'Map' ? [0, 1] : name === 'WeakMap' ? [1] : name === 'Set' ? [0] : [];
    const given = call.arguments?.[0];
    const loose = slots.filter((at) => !!held[at] && saysNothing(mod, held[at]!));
    if (!given || !loose.length || !(carriedAt(mod, given).length || mayHoldSchema(mod, given))) return;
    for (const at of loose) {
      const slot = held[at]!;
      const what = name === 'Map' && at === 0 ? `a Map of keys typed ${mod.checker.typeToString(slot)}` : `a ${name} of values typed ${mod.checker.typeToString(slot)}`;
      for (const value of valuesMadeWith(mod, call, name === 'Set' ? undefined : at)) {
        mod.putLoosely.add(keyOf(value));
        sink(mod, value, slot, what);
      }
    }
    return;
  }
  const member = calleeMember(mod, call.expression);
  const method = member?.name;
  if (member && (method === 'call' || method === 'apply')) {
    if (isReflect(mod, member.receiver)) {
      // `Reflect.apply(Array.prototype.push, rows, [todo])`
      const [run, into, ...given] = call.arguments;
      const put = run && into && mayFill(mod, run) && !heldFiller(mod, run) && isContainerType(mod, typeAt(mod, into)) ? given.find((each) => holdsSchema(mod, each)) : undefined;
      if (put) reportPutElsewhere(mod, put, into!, shortText(mod, call));
      return;
    }
    // `Array.prototype.push.call(rows, todo)`, `push.call(rows, todo)` of `const { push } = Array.prototype`.
    const [into, ...given] = call.arguments;
    const held = () => given.find((each) => holdsSchema(mod, spreadOperand(mod, each)));
    if (into && mayFill(mod, member.receiver) && isContainerType(mod, typeAt(mod, into))) {
      const put = held();
      if (put) reportPutElsewhere(mod, spreadOperand(mod, put), into, shortText(mod, call));
      return;
    }
    // `add.call(undefined, rows, todo)` of a function that puts what it is given into a list it is given.
    if (method === 'call' && given.length > 1) {
      const list = given.find((each, index) => isContainerType(mod, typeAt(mod, each)) && functionsRun(mod, member.receiver).fns.some((fn) => putsOf(mod, fn, index).length > 0));
      const put = list && given.find((each) => !same(each, list) && holdsSchema(mod, spreadOperand(mod, each)));
      if (put) reportPutElsewhere(mod, spreadOperand(mod, put), list!, shortText(mod, call));
    }
    return;
  }
  if (member && (method === 'set' || method === 'defineProperty') && isReflect(mod, member.receiver)) {
    // `Reflect.set(rows, 1, todo)`
    const [into, , put] = call.arguments;
    if (into && put && isContainerType(mod, typeAt(mod, into)) && holdsSchema(mod, put)) reportPutElsewhere(mod, put, into, shortText(mod, call));
    return;
  }
  if (!member || !method || !FILLERS.has(method) || !call.arguments.length) return;
  // `rows.set(todo, true)` on a Map of keys typed loosely: the key is put in, and read back by `keys()`, `entries()`,
  // `forEach` or iteration (not a WeakMap's, which cannot be listed).
  if (method === 'set' && call.arguments.length > 1 && carriedAt(mod, call.arguments[0]!).length) putKey(mod, call as Ast.CallExpression, member.receiver);
  // (Only data that the query has: asked first, before the checker is asked anything.)
  const puts = method === 'set' ? call.arguments.slice(1, 2) : method === 'splice' ? call.arguments.slice(2) : method === 'fill' ? call.arguments.slice(0, 1) : call.arguments;
  const carried = puts.some((put) => carriedAt(mod, spreadOperand(mod, put)).length);
  if (!carried && !puts.some((put) => holdsSchema(mod, spreadOperand(mod, put)))) return;
  if (carried && putIntoParameter(mod, call as Ast.CallExpression, member, puts)) return;
  const receiver = withoutNull(mod, typeAt(mod, member.receiver));
  const name = receiver.getSymbol()?.name ?? '';
  const held = mod.facts.typeArguments(receiver);
  const list = mod.facts.isArray(receiver) && name === 'Array';
  const slot = list && method !== 'set' && method !== 'add' ? held[0]
    : /^(Weak)?Map$/.test(name) && method === 'set' ? held[1]
    : name === 'Set' && method === 'add' ? held[0] : undefined;
  if (slot && putAsAny(mod, member.receiver, slot, puts.map((each) => spreadOperand(mod, each)), (own) => list ? `${/\W/.test(own) ? `(${own})` : own}[]`
    : name === 'Set' ? `Set<${own}>` : `${name}<${mod.checker.typeToString(held[0]!)}, ${own}>`)) return;
  if (slot && looselyTyped(mod, withoutNull(mod, slot)) && !onlyFilledHere(mod, member.receiver)) for (const each of puts) putInLoose(mod, spreadOperand(mod, each), member.receiver);
  if (!slot || !saysNothing(mod, slot)) {
    // (A Map of records of unknown, `Map<string, Record<string, unknown>>`: said as data handed to a type that reads any key.)
    if (!slot || mod.facts.carried(slot).length || heldTypenames(mod, slot).length) putElsewhere(mod, call as Ast.CallExpression, member.receiver, puts);
    return;
  }
  // Only filled and asked here (`seen.has(todo) || seen.add(todo)`): no value of it is read anywhere.
  if (onlyFilledHere(mod, member.receiver)) return;
  const what = `"${textOf(mod, member.receiver)}" holds values typed ${mod.checker.typeToString(slot)}`;
  for (const each of puts) {
    // (`kept.push(...todos)`: each of the list.)
    const put = spreadOperand(mod, each);
    mod.putLoosely.add(keyOf(put));
    sink(mod, put, slot, what);
  }
}

/**
 * TACTIQL1160 for data put into a container whose values are typed `any`, or with `any` in place of data inside them
 * (`rows: any[]`, `Map<string, any[]>`), as for the same data written in it (`const rows: any[] = [todo]`): what is read of
 * it there is read untyped. True where the type is so, also where nothing reads a value out of the container.
 */
function putAsAny(mod: ModuleAnalysis, receiver: Ast.Node, slot: Sync.Type, puts: readonly Ast.Node[], typed: (own: string) => string, keys = false): boolean {
  const own = (put: Ast.Node) => mod.facts.isList(withoutNull(mod, typeAt(mod, put))) && put.parent?.kind === mod.kind.SpreadElement
    ? mod.checker.getIndexTypeOfType(withoutNull(mod, typeAt(mod, put)), mod.host.backend.sync.IndexKind.Number) ?? typeAt(mod, put) : typeAt(mod, put);
  const held = puts.filter((put) => holdsSchema(mod, put) && anyStands(mod, slot, own(put)));
  if (!held.length) return false;
  if (onlyFilledHere(mod, receiver, keys)) return true;
  const { TypeFlags } = mod.host.backend.sync;
  for (const put of held) {
    const data = mod.checker.typeToString(own(put));
    const list = shortText(mod, skipOuter(mod, receiver));
    const whole = !!(slot.flags & TypeFlags.Any);
    reportAt(mod, 'error', codes.typedAny, put,
      `"${shortText(mod, put)}" is schema data (${data}) put into "${list}", which holds ${keys ? 'keys' : 'values'} typed ${mod.checker.typeToString(slot)}, ` +
        `${whole ? '' : 'where any stands for data inside it, '}so the fields read from "${list}" cannot be followed back to the query and are not fetched. ` +
        `${whole ? `Type "${list}" by the data: ${typed(data)}` : `Write the data's type where any stands in the type of "${list}"`}${importNote(mod, data, mod.file)}.`,
      { recipe: 'remove-any' });
  }
  return true;
}

/** `putIntoContainer` for the key of `set` on a Map (not a WeakMap) whose keys are typed loosely (`Map<object, boolean>`). */
function putKey(mod: ModuleAnalysis, call: Ast.CallExpression, receiver: Ast.Node): void {
  const map = withoutNull(mod, typeAt(mod, receiver));
  const slot = map.getSymbol()?.name === 'Map' ? mod.facts.typeArguments(map)[0] : undefined;
  // (Only asked by key here, `cache.get(todo) ?? cache.set(todo, ...)`: no key of it is listed anywhere.)
  if (!slot || !saysNothing(mod, slot) || onlyFilledHere(mod, receiver, true)) return;
  const key = call.arguments[0]!;
  if (putAsAny(mod, receiver, slot, [key], (own) => `Map<${own}, ${mod.checker.typeToString(mod.facts.typeArguments(map)[1]!)}>`, true)) return;
  mod.putLoosely.add(keyOf(key));
  putInLoose(mod, key, receiver);
  sink(mod, key, slot, `"${textOf(mod, receiver)}" holds keys typed ${mod.checker.typeToString(slot)}`);
}

/**
 * What `new Map(...)` or `new Set(...)` is made with: each value of a list written out (`[[todo.id, todo]]`), or each
 * key (`at` 0), so the advice names it, else the whole list.
 */
export function valuesMadeWith(mod: ModuleAnalysis, made: Ast.NewExpression, at = 1): Ast.Expression[] {
  const k = mod.kind;
  const given = made.arguments?.[0];
  if (!given) return [];
  const entries = skipOuter(mod, given);
  if (entries.kind !== k.ArrayLiteralExpression) return [given];
  const set = textOf(mod, made.expression) === 'Set';
  return (entries as Ast.ArrayLiteralExpression).elements.flatMap((element) => {
    const entry = skipOuter(mod, element);
    const value = !set && entry.kind === k.ArrayLiteralExpression ? (entry as Ast.ArrayLiteralExpression).elements[at] : element;
    return value ? [value] : [];
  });
}

/**
 * `items.push(todo)`, `props.items.unshift(todo)`, `byId.set(todo.id, todo)` into a list, Map or Set a component or a
 * hook is given (a prop, a parameter): what reads it is where the caller made it, which the compiler does not follow
 * back to what is put in here, so TACTIQL1007. So too a function of this module, not generic, handed such a list and
 * putting data into it (`addTodo(props.items, todo)`), said at the call. (A list a function is given by the code that
 * made it is followed by the fills, see `withFills`; a generic function's puts are said at its call, `reportEscape`;
 * a reducer's state by the walk of `changeFrom`.)
 */
function putIntoParameter(mod: ModuleAnalysis, call: Ast.CallExpression, member: { receiver: Ast.Node; name?: string }, puts: readonly Ast.Expression[]): boolean {
  const put = puts.find((candidate) => carriedAt(mod, candidate).length);
  const owner = put && namesProp(mod, member.receiver) && isContainerType(mod, typeAt(mod, member.receiver)) ? propRooted(mod, member.receiver) : undefined;
  if (!put || !owner) return false;
  reportPutIntoProp(mod, put, owner, textOf(mod, member.receiver), shortText(mod, call));
  return true;
}

/** `Reflect`, as written. */
function isReflect(mod: ModuleAnalysis, receiver: Ast.Node): boolean {
  const inner = skipOuter(mod, receiver);
  return inner.kind === mod.kind.Identifier && (inner as Ast.Identifier).text === 'Reflect';
}

/** Whether a function named here may be a method that fills a list, Map or Set (`Array.prototype.push`, `push` of `const { push } = Array.prototype`). */
function mayFill(mod: ModuleAnalysis, run: Ast.Node, depth = 0): boolean {
  const k = mod.kind;
  const inner = skipOuter(mod, run);
  const member = calleeMember(mod, inner);
  if (member?.name) return FILLERS.has(member.name);
  if (inner.kind !== k.Identifier || depth > 4) return false;
  const declaration = declarationOf(mod, inner);
  if (declaration?.kind === k.BindingElement) {
    const { propertyName, name } = declaration as Ast.BindingElement;
    const taken = nameOfProperty(mod, (propertyName ?? name) as Ast.PropertyName);
    return !!taken && FILLERS.has(taken);
  }
  const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
  return !!initializer && mayFill(mod, initializer, depth + 1);
}

/** The list, Map or Set of data a filling method is taken off without being called (`rows.push`, handed on or bound). */
function heldFiller(mod: ModuleAnalysis, node: Ast.Node): Ast.Node | undefined {
  const inner = skipOuter(mod, node);
  if (inner.kind !== mod.kind.PropertyAccessExpression || !FILLERS.has((inner as Ast.PropertyAccessExpression).name.text)) return undefined;
  const receiver = (inner as Ast.PropertyAccessExpression).expression;
  return isFillableType(mod, typeAt(mod, receiver)) && holdsSchema(mod, receiver) ? receiver : undefined;
}

/**
 * Data put into a list, Map or Set some way that names no value at the put: a method taken off it (`rows.push.bind(rows)`,
 * `todos.forEach(seen.add, seen)`) or named by a key, and a loop that assigns each item to a place in it (`for (rows[1] of todos)`).
 */
export function checkPutsUnseen(mod: ModuleAnalysis): void {
  const { text } = mod.sourceFile;
  const methods = /\.\s*(push|unshift|splice|fill|set|add)\b(?!\s*(\(|<|\?\.\s*\())/.test(text);
  const loops = /\bfor\s*(await\s*)?\(\s*(?!const\b|let\b|var\b)[^;]*?\bof\b/.test(text);
  const keyed = /\[[^\]\n]+\]\s*\(/.test(text);
  if (!methods && !loops && !keyed) return;
  const k = mod.kind;
  const visit = (node: Ast.Node): void => {
    const by = keyed && node.kind === k.CallExpression ? skipOuter(mod, (node as Ast.CallExpression).expression) : undefined;
    if (by?.kind === k.ElementAccessExpression) {
      // `rows['push'](todo)`, or by a key that says the method.
      const { expression, argumentExpression } = by as Ast.ElementAccessExpression;
      const key = (typeAt(mod, argumentExpression) as Sync.StringLiteralType).value;
      const put = typeof key === 'string' && FILLERS.has(key) && isFillableType(mod, typeAt(mod, expression))
        ? (node as Ast.CallExpression).arguments.find((each) => holdsSchema(mod, spreadOperand(mod, each))) : undefined;
      if (put) reportPutElsewhere(mod, spreadOperand(mod, put), expression, shortText(mod, node));
    }
    if (node.kind === k.PropertyAccessExpression && methods) {
      const up = skipOuterUp(mod, node.parent);
      const called = up.kind === k.CallExpression && same(skipOuter(mod, (up as Ast.CallExpression).expression), node);
      const list = called ? undefined : heldFiller(mod, node);
      if (list) {
        const { name } = node as Ast.PropertyAccessExpression;
        const named = shortText(mod, skipOuter(mod, list));
        const held = [...new Set([...carriedAt(mod, list), ...heldTypenames(mod, typeAt(mod, list))])].join(' | ');
        const given = name.text === 'set' ? 'key, todo' : 'todo';
        reportAt(mod, 'error', codes.slotNotTraceable, node,
          `"${name.text}" is taken off "${named}" here and not called (\`${shortText(mod, node)}\`), so what is put into it through that function is not followed: ` +
            `the fields read of the ${held} data in "${named}" would not be fetched for it. Call it where the data is put in, in a function of its own: (${given}) => ${named}.${name.text}(${given}).`,
          { recipe: 'make-new-list' });
      }
    } else if (node.kind === k.ForOfStatement && (node as Ast.ForOfStatement).initializer.kind !== k.VariableDeclarationList) {
      const { initializer, expression } = node as Ast.ForOfStatement;
      const place = placeIn(mod, initializer);
      if (place && holdsSchema(mod, expression)) reportPutElsewhere(mod, expression, (place as Ast.PropertyAccessExpression).expression, `for (${shortText(mod, initializer)} of ${shortText(mod, expression)})`);
    }
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
}

/**
 * The reads of this module through the props of a JSX element (see `element-props.ts`): typed `any` by React 18, `unknown`
 * by React 19, or by the code (`ReactElement<{ todo: { text: string } }>`), which says nothing of the data either.
 */
function readsOfElements(mod: ModuleAnalysis): readonly ElementPropRead[] {
  if (mod.elementReads) return mod.elementReads;
  const typed = new Set<Ast.Node>();
  const reads = elementPropReads(mod.sourceFile, mod.kind, (node) => {
    // (`tabs.map((tab: any) => tab.props.todo)`: an element all the same.)
    const type = typeUnderAny(mod, node);
    const props = mod.facts.propertyType(type, 'props');
    if (!props || !mod.facts.propertySymbol(type, 'type') || !mod.facts.propertySymbol(type, 'key')) return false;
    if (!(props.flags & mod.host.backend.sync.TypeFlags.Any)) typed.add(node);
    return true;
  });
  return mod.elementReads = reads.flatMap((read) => (typed.has(read.of) ? typedReads(mod, read) : [read]));
}

/**
 * A read of an element's props that have a type: of a prop that may hold data the type does not name (`todo: { text: string }`),
 * said by its name. Of the props used whole, those the type they are used by names (`tab.props as { todo: { text: string } }`):
 * a slot that hands on whatever its child has, `cloneElement(child, { ...own, ...child.props })`, reads none of them.
 */
function typedReads(mod: ModuleAnalysis, read: ElementPropRead): ElementPropRead[] {
  const hides = (type: Sync.Type | undefined): boolean => {
    const own = type && withoutNull(mod, type);
    return !!own && !!(own.flags & (mod.host.backend.sync.TypeFlags.Object | mod.host.backend.sync.TypeFlags.Unknown | mod.host.backend.sync.TypeFlags.Any)) &&
      !mod.facts.carried(own).length && !mod.facts.callSignaturesOf(own).length;
  };
  if (read.name !== undefined) {
    const at = read.node.kind === mod.kind.BindingElement ? (read.node as Ast.BindingElement).name! : read.node;
    return hides(typeAt(mod, at)) ? [{ ...read, typed: true }] : [];
  }
  let whole = read.node;
  while (whole.parent && isWrapper(mod, whole.parent)) whole = whole.parent;
  const type = withoutNull(mod, typeAt(mod, whole));
  if (!(type.flags & mod.host.backend.sync.TypeFlags.Object)) return [];
  return mod.checker.getPropertiesOfType(type).flatMap(({ name }) => (hides(mod.facts.propertyType(type, name)) ? [{ ...read, name, typed: true as const }] : []));
}

export function readsElementProps(mod: ModuleAnalysis): boolean {
  return readsOfElements(mod).length > 0;
}

/** The names of the props an element written in this module is given schema data as. */
export function dataPropsOf(mod: ModuleAnalysis): ReadonlySet<string> {
  return mod.propsOfData ??= dataProps(mod.sourceFile, mod.kind, (value) => holdsSchema(mod, value));
}

/**
 * TACTIQL1001 for data read through an element's props (`tab.props.todo.text`), by the name of a prop some element is
 * given data as: one of this module here, one of another where the whole project is checked (`given`, see `orphanReads`).
 */
export function elementPropErrors(mod: ModuleAnalysis, given?: ReadonlySet<string>): Diagnostic[] {
  const reads = readsOfElements(mod);
  if (!reads.length) return [];
  const own = dataPropsOf(mod);
  const said = (names: ReadonlySet<string>, name: string | undefined) => (name === undefined ? names.size > 0 : names.has(name));
  return reads.filter(({ name }) => (given ? !said(own, name) && said(given, name) : said(own, name))).map(({ node, name, typed }) => {
    const text = shortText(mod, node);
    return diagnosticAt(mod, 'error', codes.untraceable, node.getStart(mod.sourceFile), node.end,
      `Cannot tell where "${text}" comes from: it is read of the props of a JSX element${typed ? '' : ', which are typed any'}, and the compiler does not follow them to what the element is given` +
        `${name === undefined ? '' : ` (<... ${name}={...} />)`}, so what is read of it here is not added to the query. ` +
        'Read the data itself: keep it beside the element ({ todo, element: <Tab todo={todo} /> }), or go through the list the elements are made from.',
      { recipe: 'read-beside-the-element' });
  });
}

/** The element or member an assignment target sets, itself or in a pattern (`rows[1]`, `[rows[1]]`). */
function placeIn(mod: ModuleAnalysis, target: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  const inner = skipOuter(mod, target);
  if (inner.kind === k.ElementAccessExpression || inner.kind === k.PropertyAccessExpression) return inner;
  if (inner.kind !== k.ArrayLiteralExpression && inner.kind !== k.ObjectLiteralExpression) return undefined;
  let found: Ast.Node | undefined;
  inner.forEachChild((child) => {
    found ??= placeIn(mod, child.kind === k.PropertyAssignment ? (child as Ast.PropertyAssignment).initializer : child);
  });
  return found;
}

/**
 * `sections[0].rows.push(todo)`, `(todos as Todo[]).push(todo)`, `produce(todos, (draft) => { draft.push(todo); })`: data put
 * into a list, Map or Set that something else may read, where the compiler does not follow that read to what is put in
 * (see `fillsFollowed`): TACTIQL1007 at the data.
 */
function putElsewhere(mod: ModuleAnalysis, call: Ast.CallExpression, receiver: Ast.Node, puts: readonly Ast.Node[]): void {
  const put = puts.map((each) => spreadOperand(mod, each)).find((each) => holdsSchema(mod, each));
  if (!put || !isContainerType(mod, typeAt(mod, receiver)) || fillsFollowed(mod, receiver)) return;
  reportPutElsewhere(mod, put, receiver, shortText(mod, call));
}

function reportPutElsewhere(mod: ModuleAnalysis, put: Ast.Node, receiver: Ast.Node, how: string): void {
  const list = shortText(mod, skipOuter(mod, receiver));
  const held = carriedAt(mod, put).length ? carriedAt(mod, put) : heldTypenames(mod, typeAt(mod, put));
  const root = chainStart(mod, receiver);
  const declared = root.kind === mod.kind.Identifier ? declarationOf(mod, root)?.getSourceFile() : undefined;
  const [where, advice] = declared && declared !== mod.sourceFile
    ? [`which ${basename(declared.fileName)} declares and any module may read`, 'Make it in the function that reads it, or keep ids in it']
    : ['which something else may read, under another name or through an object that holds it', isListValue(mod, receiver)
      ? `Make a new list instead ([...${list}, ${shortText(mod, put)}]) and read that` : 'Put it into one made in this function and held in a const, and read that'];
  reportAt(mod, 'error', codes.slotNotTraceable, put,
    `${held.join(' | ')} data is put into "${list}" here (\`${how}\`), ${where}: what is read of it there is not followed back to what is put in, ` +
      `so its fields would not be fetched. ${advice}.`,
    { recipe: 'make-new-list' });
}

/**
 * Whether what is put into a container is followed to everything that reads it: one this code makes and holds by a name
 * (`const rows = todos.filter(...)`, see `withFills`), a member of an object made there (`acc.open`), a list kept in one
 * (`byKind.get(key)!`), the accumulator of a `reduce`, or what a function of this module is given (its calls are checked,
 * see `handedPropList`). `within`: only what is made in that function, for what it returns.
 */
function fillsFollowed(mod: ModuleAnalysis, node: Ast.Node, within?: FnNode, depth = 0): boolean {
  const k = mod.kind;
  const inner = skipOuter(mod, node);
  if (depth > 8) return false;
  if (depth === 0 && ofReducer(mod, inner)) return true;
  const on = (next: Ast.Node, fn = within) => fillsFollowed(mod, next, fn, depth + 1);
  if (isContainer(mod, inner)) return true;
  switch (inner.kind) {
    case k.ConditionalExpression:
      return on((inner as Ast.ConditionalExpression).whenTrue) && on((inner as Ast.ConditionalExpression).whenFalse);
    case k.BinaryExpression: {
      // `m.get(key) ?? []`, `(byKind[key] ??= [])`.
      const { left, right, operatorToken } = inner as Ast.BinaryExpression;
      if (operatorToken.kind === k.CommaToken) return on(right);
      return on(left) && (on(right) || isAssignment(mod, inner));
    }
    case k.ElementAccessExpression: {
      const { expression } = inner as Ast.ElementAccessExpression;
      return heldInHook(mod, inner) || madeMember(mod, expression, undefined, within) || (ownLists(mod, expression) && on(expression));
    }
    case k.PropertyAccessExpression: {
      const { expression, name } = inner as Ast.PropertyAccessExpression;
      const holder = skipOuter(mod, expression);
      // (A ref's, a state's or a reducer's: said where it is read, TACTIQL1001. An object of a class: so too.)
      return holder.kind === k.ThisKeyword || heldInHook(mod, holder) || madeMember(mod, holder, name.text, within) ||
        // `(byKind.open ??= []).push(todo)` of a record.
        (isRecordType(mod, typeAt(mod, holder)) && on(holder));
    }
    case k.CallExpression: {
      const member = calleeMember(mod, (inner as Ast.CallExpression).expression);
      if (member?.name === 'get') return ownLists(mod, member.receiver) && on(member.receiver);
      const memo = hookName(mod, (inner as Ast.CallExpression).expression) === 'useMemo' ? (inner as Ast.CallExpression).arguments[0] : undefined;
      const callee = skipOuter(mod, memo ?? (inner as Ast.CallExpression).expression);
      const fn = isFunctionLiteral(mod, callee) ? callee as FnNode : ownFunction(mod, callee);
      const returned = fn && returnsOf(mod, fn);
      return !!returned?.length && returned.every((each) => on(each, fn));
    }
    case k.Identifier: {
      const declaration = declarationOf(mod, inner);
      if (!declaration || declaration.getSourceFile() !== mod.sourceFile) return false;
      if (declaration.kind === k.Parameter && keptFrom(mod, inner, declaration.parent!)) return false;
      if (within && !(declaration.pos >= within.pos && declaration.end <= within.end)) return false;
      return fillsFollowedOf(mod, declaration, on);
    }
    default:
      return false;
  }
}

/**
 * Whether a member of an object is a list made where the object is: `acc.open`, `acc[done ? 'done' : 'open']` of
 * `const acc = { open: [], done: [] }`, or of the object a `reduce` starts from. Without a name, each list of it.
 * `within`: only of an object made in that function (`const at = (key) => by[key]` gives out a list of another's).
 */
function madeMember(mod: ModuleAnalysis, holder: Ast.Node, name?: string, within?: FnNode): boolean {
  const k = mod.kind;
  const inner = skipOuter(mod, holder);
  const declaration = inner.kind === k.Identifier ? declarationOf(mod, inner) : undefined;
  if (declaration?.getSourceFile() !== mod.sourceFile) return false;
  if (within && !(declaration.pos >= within.pos && declaration.end <= within.end)) return false;
  const start = declaration.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer
    : declaration.kind === k.Parameter && isReduceAccumulator(mod, declaration as Ast.ParameterDeclaration, true)
      ? (skipOuterUp(mod, declaration.parent!.parent) as Ast.CallExpression).arguments[1] : undefined;
  const literal = start && skipOuter(mod, start);
  if (literal?.kind !== k.ObjectLiteralExpression || !(literal as Ast.ObjectLiteralExpression).properties.length) return false;
  // (`{ open }` of `const open = []`: under the name it has there, see `fillsOf`.)
  const made = (property: Ast.Node) => property.kind === k.ShorthandPropertyAssignment ||
    (property.kind === k.PropertyAssignment && isContainer(mod, (property as Ast.PropertyAssignment).initializer));
  const members = (literal as Ast.ObjectLiteralExpression).properties.filter((each) => each.kind === k.SpreadAssignment || name === undefined || nameOfProperty(mod, each.name) === name);
  return members.length > 0 && members.every(made);
}

/** Whether the lists in a container are made there (`[[...open], []]`), none another name holds too (`[open, done]`), whose reads are its own. */
function ownLists(mod: ModuleAnalysis, container: Ast.Node): boolean {
  const k = mod.kind;
  let made = skipOuter(mod, container);
  if (made.kind === k.Identifier) {
    const declaration = declarationOf(mod, made);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== mod.sourceFile || !(declaration as Ast.VariableDeclaration).initializer) return true;
    made = skipOuter(mod, (declaration as Ast.VariableDeclaration).initializer!);
  }
  const own = (node: Ast.Node): boolean => {
    const inner = skipOuter(mod, node);
    if (inner.kind === k.ArrayLiteralExpression) return (inner as Ast.ArrayLiteralExpression).elements.every(own);
    // (`new Map(kept)`: the lists of `kept`, filled through either, see `fillsOf`.)
    if (inner.kind === k.NewExpression) return ((inner as Ast.NewExpression).arguments ?? []).every((each) => skipOuter(mod, each).kind === k.Identifier || own(each));
    return inner.kind !== k.Identifier || !isContainerType(mod, typeAt(mod, inner));
  };
  return (made.kind !== k.ArrayLiteralExpression && made.kind !== k.NewExpression) || own(made);
}

/** `fillsFollowed` for what a name is declared as. */
function fillsFollowedOf(mod: ModuleAnalysis, declaration: Ast.Node, on: (next: Ast.Node, within?: FnNode) => boolean): boolean {
  const k = mod.kind;
  if (declaration.kind === k.VariableDeclaration) {
    const { initializer, parent } = declaration as Ast.VariableDeclaration;
    // `for (const list of byKind.values()) list.push(todo)`
    if (parent?.parent?.kind === k.ForOfStatement) return takenOutOf(mod, (parent.parent as Ast.ForOfStatement).expression, on);
    const written = writesOf(mod, (declaration as Ast.VariableDeclaration).name);
    return (!initializer || isNullish(mod, initializer) || heldInHook(mod, initializer) || on(initializer)) &&
      written.every((write) => write.kind === 'other' || (write.kind === 'value' && on(write.node)));
  }
  if (declaration.kind === k.BindingElement) {
    let at: Ast.Node = declaration;
    while (at.kind === k.BindingElement) at = at.parent!.parent!;
    if (at.kind === k.Parameter) return parameterFollowed(mod, at as Ast.ParameterDeclaration, on, true);
    if (at.parent?.parent?.kind === k.ForOfStatement) return takenOutOf(mod, (at.parent.parent as Ast.ForOfStatement).expression, on);
    const source = (at as Ast.VariableDeclaration).initializer;
    if (!source) return false;
    if (heldInHook(mod, source)) return true;
    const made = skipOuter(mod, source);
    // `const [open, done] = [todos.filter(...), []]`: each list is made there.
    if (made.kind === k.ArrayLiteralExpression) return (made as Ast.ArrayLiteralExpression).elements.every((each) => isContainer(mod, each));
    const fn = made.kind === k.CallExpression ? ownFunction(mod, (made as Ast.CallExpression).expression) : undefined;
    const returned = fn && returnsOf(mod, fn).map((each) => skipOuter(mod, each));
    return !!returned?.length && returned.every((each) => each.kind === k.ArrayLiteralExpression
      ? (each as Ast.ArrayLiteralExpression).elements.every((item) => on(item, fn))
      : each.kind === k.ObjectLiteralExpression && (each as Ast.ObjectLiteralExpression).properties.every((property) =>
        property.kind === k.PropertyAssignment ? !isContainerType(mod, typeAt(mod, (property as Ast.PropertyAssignment).initializer)) || on((property as Ast.PropertyAssignment).initializer, fn)
          : property.kind === k.ShorthandPropertyAssignment && (!isContainerType(mod, typeAt(mod, property.name!)) || on(property.name!, fn))));
  }
  return declaration.kind === k.Parameter && parameterFollowed(mod, declaration as Ast.ParameterDeclaration, on, false);
}

/** Whether a list is a part of what a `useReducer` hands its reducer (its state, an action), under any name: `changeFrom` says what is put into it. */
export function ofReducer(mod: ModuleAnalysis, value: Ast.Node): boolean {
  for (let at = value.parent; at; at = at.parent) if (isFnNode(mod, at) && reducerSite(mod, at as FnNode)) return true;
  return false;
}

/** What a chain of members starts at (`state` of `state.groups[0].rows`). */
export function chainStart(mod: ModuleAnalysis, value: Ast.Node): Ast.Node {
  const k = mod.kind;
  let root = skipOuter(mod, value);
  while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = skipOuter(mod, (root as Ast.PropertyAccessExpression).expression);
  return root;
}

/**
 * Whether a value is what a hook keeps across renders (a ref, a state): what is put into it is said where it is read
 * (TACTIQL1001). Not what a context gives: its readers are followed to what its providers are given, and a list one of
 * them puts data into (`useContext(Rows).push(todo)`) is the others' too.
 */
function heldInHook(mod: ModuleAnalysis, value: Ast.Node): boolean {
  const k = mod.kind;
  let root = chainStart(mod, value);
  if (root.kind === k.Identifier) {
    let declaration: Ast.Node | undefined = declarationOf(mod, root);
    while (declaration?.kind === k.BindingElement) declaration = declaration.parent?.parent;
    const initializer = declaration?.kind === k.VariableDeclaration && declaration.getSourceFile() === mod.sourceFile ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    if (!initializer) return false;
    root = chainStart(mod, initializer);
  }
  const hook = root.kind === k.CallExpression ? stateHook(mod, (root as Ast.CallExpression).expression) : undefined;
  return !!hook && hook !== 'useContext';
}

/** Whether a use of a parameter is in a function its own function keeps or hands out (`return { add(todo) { rows.push(todo); } }`), not a callback a call there runs. */
function keptFrom(mod: ModuleAnalysis, use: Ast.Node, owner: Ast.Node): boolean {
  for (let at = use.parent; at && !same(at, owner); at = at.parent) {
    if (isFnNode(mod, at) && skipOuterUp(mod, at.parent).kind !== mod.kind.CallExpression) return true;
  }
  return false;
}

/** The lists a loop or a callback takes out of a container: the container's own (see `takenOut`). */
function takenOutOf(mod: ModuleAnalysis, node: Ast.Node, on: (next: Ast.Node) => boolean): boolean {
  const inner = skipOuter(mod, node);
  const member = inner.kind === mod.kind.CallExpression ? calleeMember(mod, (inner as Ast.CallExpression).expression) : undefined;
  if (!member?.name) return ownLists(mod, inner) && on(inner);
  if (textOf(mod, member.receiver) === 'Object' && (member.name === 'values' || member.name === 'entries')) return on((inner as Ast.CallExpression).arguments[0]!);
  return SAME_ITEMS.has(member.name) && on(member.receiver);
}

function parameterFollowed(mod: ModuleAnalysis, parameter: Ast.ParameterDeclaration, on: (next: Ast.Node) => boolean, taken: boolean): boolean {
  const k = mod.kind;
  const fn = parameter.parent;
  if (!fn || !isFnNode(mod, fn)) return false;
  if (isReduceAccumulator(mod, parameter)) return true;
  const around = skipOuterUp(mod, fn.parent);
  if ((fn.kind === k.ArrowFunction || fn.kind === k.FunctionExpression) && around.kind === k.CallExpression) {
    // `byKind.forEach((list) => list.push(todo))`
    const member = calleeMember(mod, (around as Ast.CallExpression).expression);
    return !!member?.name && ITEM_CALLBACKS.has(member.name) && same(fn.parameters[0], parameter) && isContainerType(mod, typeAt(mod, member.receiver)) &&
      takenOutOf(mod, member.receiver, on);
  }
  // A function of this module given the list itself: what its calls give it is checked there. One given an object that
  // holds the list (`function add({ rows }, todo)`) is not followed.
  return !taken && parameter.name.kind === k.Identifier && !!functionName(mod, fn as FnNode);
}

/**
 * `addTodo(props.items, todo)`, `addTodo(todos as Todo[], todo)`: a function of the project, not generic, that puts data
 * into the list it is given there, where that is a prop or a list something else may read (see `fillsFollowed`).
 */
export function handedPropList(mod: ModuleAnalysis, call: Ast.CallExpression): void {
  const k = mod.kind;
  const callee = skipOuter(mod, call.expression);
  if (callee.kind !== k.Identifier || !call.arguments.length) return;
  const name = (callee as Ast.Identifier).text;
  const own = fillingFunctions(mod).has(name);
  // (Another module's function: only where it is handed a list of data that can be filled and is not made here.)
  if (!own && !importedFrom(mod, name)) return;
  const loose = own ? call.arguments : call.arguments.filter((argument) => listLike(mod, argument) && isFillableType(mod, typeAt(mod, argument)) &&
    carriedAt(mod, argument).length > 0 && (!fillsFollowed(mod, argument) || (isContainer(mod, argument) && holdsSchema(mod, call))));
  if (!loose.length) return;
  const fn = own ? ownFunction(mod, call.expression) : calleeBodies(mod, call)[0];
  if (!fn?.body || fn.typeParameters?.length) return;
  for (const [index, argument] of call.arguments.entries()) {
    const parameter = fn.parameters[index];
    if (!loose.includes(argument) || !parameter || parameter.name.kind !== k.Identifier || parameter.dotDotDotToken || !isContainerType(mod, typeAt(mod, argument))) continue;
    const prop = own && namesProp(mod, argument) && !!propRooted(mod, argument);
    // (A list made in the call itself and given back, `const all = add([...todos], extra)`: no name holds it to follow.)
    const unnamed = isContainer(mod, argument) && holdsSchema(mod, call);
    if (!prop && own && !unnamed && fillsFollowed(mod, argument)) continue;
    const found = putsInto(mod, fn, parameter).find((put) => own ? put.arguments.some((value) => holdsSchema(mod, spreadOperand(mod, value))) : put.arguments.length);
    if (!found) continue;
    if (prop) reportPutIntoProp(mod, argument, fn, textOf(mod, argument), shortText(mod, found));
    else reportPutElsewhere(mod, argument, argument, `${shortText(mod, found)}\` in \`${name}`);
  }
}

/** By the syntax alone: whether an argument may name a list (`rows`, `todos as Todo[]`, `props.rows`, `getRows()`). */
function listLike(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const inner = skipOuter(mod, node);
  return [k.Identifier, k.PropertyAccessExpression, k.ElementAccessExpression, k.CallExpression].includes(inner.kind);
}

/** The names of the functions of this module that put something into a parameter of theirs, by the syntax alone. */
function fillingFunctions(mod: ModuleAnalysis): ReadonlySet<string> {
  if (mod.fillers) return mod.fillers;
  const k = mod.kind;
  const found = new Set<string>();
  mod.fillers = found;
  if (mod.sourceFile.text.search(FILLER_CALLS) < 0) return found;
  const visit = (node: Ast.Node): void => {
    const into = node.kind === k.CallExpression ? calleeMember(mod, (node as Ast.CallExpression).expression) : undefined;
    const receiver = into?.name && FILLERS.has(into.name) ? skipOuter(mod, into.receiver) : undefined;
    if (receiver?.kind === k.Identifier) {
      const { text } = receiver as Ast.Identifier;
      for (let at = node.parent; at; at = at.parent) {
        if (!isFnNode(mod, at) || !(at as FnNode).parameters.some((parameter) => parameter.name.kind === k.Identifier && (parameter.name as Ast.Identifier).text === text)) continue;
        const name = functionName(mod, at as FnNode);
        if (name) found.add(name);
        break;
      }
    }
    node.forEachChild(visit);
  };
  mod.sourceFile.forEachChild(visit);
  return found;
}

/** The calls in a function that put something into the container a parameter of it is (`list.push(todo)`). */
function putsInto(mod: ModuleAnalysis, fn: FnNode, parameter: Ast.ParameterDeclaration): Ast.CallExpression[] {
  const k = mod.kind;
  const { text } = parameter.name as Ast.Identifier;
  const found: Ast.CallExpression[] = [];
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.CallExpression) {
      const into = calleeMember(mod, (node as Ast.CallExpression).expression);
      const receiver = into?.name && FILLERS.has(into.name) ? skipOuter(mod, into.receiver) : undefined;
      if (receiver?.kind === k.Identifier && (receiver as Ast.Identifier).text === text && same(declarationOf(mod, receiver), parameter)) found.push(node as Ast.CallExpression);
    }
    node.forEachChild(visit);
  };
  visit(fn.body!);
  return found;
}

function reportPutIntoProp(mod: ModuleAnalysis, at: Ast.Node, fn: FnNode | undefined, list: string, put: string): void {
  const owner = (fn && functionName(mod, fn)) ?? 'this function';
  reportAt(mod, 'error', codes.slotNotTraceable, at,
    `"${owner}" puts data into "${list}" (\`${put}\`), a list its caller passes in: what reads it is where the caller made it, ` +
      'which the compiler does not follow back to what is put in here, so its fields are not fetched. Take a function that adds it where ' +
      'the list is made instead (`onAdd={(todo) => setItems([...items, todo])}` in the caller), or keep the id.',
    { recipe: 'add-where-made' });
}

/** The function of this module a callee names: a function declaration, or a `const` of a function written out. */
function ownFunction(mod: ModuleAnalysis, callee: Ast.Node): FnNode | undefined {
  const k = mod.kind;
  const inner = skipOuter(mod, callee);
  if (inner.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, inner);
  if (declaration?.getSourceFile() !== mod.sourceFile) return undefined;
  if (declaration.kind === k.FunctionDeclaration) return declaration as FnNode;
  const initializer = declaration.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
  return initializer && isFunctionLiteral(mod, skipOuter(mod, initializer)) ? skipOuter(mod, initializer) as FnNode : undefined;
}

/**
 * By the syntax alone, before the checker is asked: whether a value names (`items`, `props.items`) a parameter of the
 * component or hook it is written in, not hidden by a parameter of a function between.
 */
function namesProp(mod: ModuleAnalysis, value: Ast.Node): boolean {
  const k = mod.kind;
  let root = skipOuter(mod, value);
  while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = skipOuter(mod, (root as Ast.PropertyAccessExpression).expression);
  if (root.kind !== k.Identifier) return false;
  const text = (root as Ast.Identifier).text;
  const binds = (name: Ast.Node | undefined): boolean => !name ? false : name.kind === k.Identifier ? (name as Ast.Identifier).text === text
    : (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) &&
      (name as Ast.ObjectBindingPattern).elements.some((element) => element.kind === k.BindingElement && binds((element as Ast.BindingElement).name));
  for (let at = root.parent; at; at = at.parent) {
    if (!isFnNode(mod, at)) continue;
    if ((at as FnNode).parameters.some((parameter) => binds(parameter.name))) return /^(?:[A-Z]|use[A-Z])/.test(functionName(mod, at as FnNode) ?? '');
  }
  return false;
}

/**
 * Whether a value is a parameter of a component or a hook of this module, or a part of one (`items` of `({ items })`,
 * `props.items`): what its caller passes in, by a prop or an argument.
 */
function propRooted(mod: ModuleAnalysis, value: Ast.Node): FnNode | undefined {
  const k = mod.kind;
  let root = skipOuter(mod, value);
  while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = skipOuter(mod, (root as Ast.PropertyAccessExpression).expression);
  if (root.kind !== k.Identifier) return undefined;
  let parameter: Ast.Node | undefined = declarationOf(mod, root);
  if (parameter?.getSourceFile() !== mod.sourceFile) return undefined;
  while (parameter && parameter.kind === k.BindingElement) parameter = parameter.parent?.parent;
  const fn = parameter?.kind === k.Parameter ? parameter.parent : undefined;
  if (!fn || !isFnNode(mod, fn)) return undefined;
  // (A callback written where it is passed gets what that call gives it.)
  const around = skipOuterUp(mod, fn.parent);
  if ((fn.kind === k.ArrowFunction || fn.kind === k.FunctionExpression) && (around.kind === k.CallExpression || around.kind === k.NewExpression ||
      around.kind === k.JsxExpression)) return undefined;
  return /^(?:[A-Z]|use[A-Z])/.test(functionName(mod, fn) ?? '') ? fn : undefined;
}

function spreadOperand(mod: ModuleAnalysis, node: Ast.Node): Ast.Node {
  return node.kind === mod.kind.SpreadElement ? (node as Ast.SpreadElement).expression : node;
}

/**
 * Whether a container typed loosely (a Map, Set or list of any, unknown or object) is one no value is read out of: a
 * `const` or `let` of this module, not exported, made there (`new Set()`, `[]`, `{ cache: new Map() }`), each use of
 * which, through the same members as `receiver`, puts into it or asks it without taking a value out (`has`, `delete`,
 * `clear`, `size`, `length`; with `keys`, `get` too). A value read out of it (`get`, iteration, an index, it handed on or exported) is typed
 * so that nothing says what is read of it, so the compiler cannot follow that read to what is put in.
 */
function onlyFilledHere(mod: ModuleAnalysis, receiver: Ast.Node, keys = false): boolean {
  const k = mod.kind;
  let filled = skipOuter(mod, receiver);
  // (`seen.add(a).add(b)`: the same container.)
  for (;;) {
    const callee: Ast.Node | undefined = filled.kind === k.CallExpression ? (filled as Ast.CallExpression).expression : undefined;
    if (callee?.kind !== k.PropertyAccessExpression || !['set', 'add', 'fill'].includes((callee as Ast.PropertyAccessExpression).name.text)) break;
    filled = skipOuter(mod, (callee as Ast.PropertyAccessExpression).expression);
  }
  const { root, names: path } = propertyPath(mod, filled);
  if (root.kind !== k.Identifier) return false;
  const declaration = declarationOf(mod, root);
  if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== mod.sourceFile) return false;
  const variable = declaration as Ast.VariableDeclaration;
  const statement = variable.parent?.parent;
  if (variable.name.kind !== k.Identifier || !variable.initializer ||
      (statement?.kind === k.VariableStatement && (statement as Ast.VariableStatement).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) ||
      !(isContainer(mod, variable.initializer) || skipOuter(mod, variable.initializer).kind === k.ObjectLiteralExpression)) return false;
  const symbol = mod.checker.getSymbolAtLocation(variable.name);
  if (!symbol) return false;
  // (For its keys, `get` gives a value out, not a key.)
  const asks = new Set(['push', 'unshift', 'splice', 'fill', 'set', 'add', 'has', 'delete', 'clear', ...keys ? ['get'] : []]);
  for (const handle of symbolReferences(mod, symbol)) {
    const reference = handle.resolve();
    if (!reference || same(reference, variable.name)) continue;
    let at: Ast.Node = reference;
    for (const step of path) {
      const access = skipOuterUp(mod, at.parent);
      if (access.kind !== k.PropertyAccessExpression || (access as Ast.PropertyAccessExpression).name.text !== step) return false;
      at = access;
    }
    let outer = at;
    while (outer.parent && isWrapper(mod, outer.parent)) outer = outer.parent;
    const access = outer.parent;
    if (access?.kind !== k.PropertyAccessExpression || !same((access as Ast.PropertyAccessExpression).expression, outer)) return false;
    const name = (access as Ast.PropertyAccessExpression).name.text;
    if (name === 'size' || name === 'length') continue;
    const call = access.parent;
    if (!asks.has(name) || call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, access)) return false;
    if (GIVES_BACK.has(name) && !givenToNothing(mod, call, asks)) return false;
  }
  return true;
}

/** The methods that put a value in and give back the container or what they take out of it (`kept.splice(0)`, `[...seen.add(todo)]`). */
const GIVES_BACK = new Set(['splice', 'fill', 'set', 'add']);

/**
 * Whether nothing reads what such a call gives back: a statement of its own, also behind a condition (`ok && seen.add(x)`),
 * the receiver of a call that only puts in or asks (`seen.add(a).add(b)`), or what a function returns that its caller
 * takes to return nothing (`todos.forEach((todo) => seen.add(todo))`), or whose calls here all drop it (`const put = (todo)
 * => seen.add(todo)`, `put(todo);`).
 */
function givenToNothing(mod: ModuleAnalysis, call: Ast.Node, asks: ReadonlySet<string>, depth = 0): boolean {
  const k = mod.kind;
  let at = call;
  for (;;) {
    const parent = at.parent;
    if (isWrapper(mod, parent)) at = parent;
    else if (resultUnused(mod, at)) return true;
    else if (parent.kind === k.PropertyAccessExpression) {
      const name = (parent as Ast.PropertyAccessExpression).name.text;
      if (name === 'size' || name === 'length') return true;
      const next = parent.parent;
      if (!asks.has(name) || next?.kind !== k.CallExpression || !same((next as Ast.CallExpression).expression, parent)) return false;
      if (!GIVES_BACK.has(name)) return true;
      at = next;
    } else if (parent.kind === k.BinaryExpression) {
      const { left, operatorToken: { kind: operator } } = parent as Ast.BinaryExpression;
      if (operator !== k.CommaToken && operator !== k.AmpersandAmpersandToken && operator !== k.BarBarToken && operator !== k.QuestionQuestionToken) return false;
      if (operator === k.CommaToken && same(left, at)) return true;
      at = parent;
    } else if (parent.kind === k.ConditionalExpression) {
      if (same((parent as Ast.ConditionalExpression).condition, at)) return true;
      at = parent;
    } else if (parent.kind === k.IfStatement || parent.kind === k.ForStatement) return true;
    else if (parent.kind === k.ArrowFunction) {
      const holder = parent.parent;
      if (holder.kind === k.VariableDeclaration && (holder as Ast.VariableDeclaration).name.kind === k.Identifier) {
        const { name } = holder as Ast.VariableDeclaration;
        const statement = holder.parent?.parent;
        if (depth > 2 || !isConstName(mod, name) || (statement as Ast.VariableStatement | undefined)?.modifiers?.length) return false;
        return usesOf(mod, name as Ast.Identifier).every((use) => use.parent.kind === k.CallExpression && same((use.parent as Ast.CallExpression).expression, use) &&
          givenToNothing(mod, use.parent, new Set(), depth + 1));
      }
      const expected = mod.checker.getContextualType(parent as Ast.Expression);
      const signatures = expected ? mod.facts.callSignaturesOf(withoutNull(mod, expected)) : [];
      return signatures.length > 0 && signatures.every((signature) => !!(mod.checker.getReturnTypeOfSignature(signature).flags & mod.host.backend.sync.TypeFlags.Void));
    } else return false;
  }
}

