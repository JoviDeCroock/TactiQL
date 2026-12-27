/**
 * What a parameter holds: the data its function is called with, a callback's item, a pattern's member.
 */
import type { FnNode, ParamPath, Target, Value } from '../analysis-types.ts';
import { lazyValue } from '../analyze-functions.ts';
import { CYCLE, EMPTY, REPORTED } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { framed, type Lazy } from '../../checker/text-reads.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { addedMember, mayCarry } from '../resolution/object-members.ts';
import { untraceable } from '../resolution/untraced-reasons.ts';
import { selectField } from '../selections.ts';
import { calleeMember, isFnNode, isFunctionLiteral, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { comparatorWhy } from '../owners/comparators.ts';
import { formCallbackSite, formSiteOf, formValue } from '../packages/form-values.ts';
import { typeAt } from '../checker-access.ts';
import { reducerParameter, updatedState } from './reducers.ts';
import { itemTypedLoosely, resolveBindingElement } from './variables.ts';
import { consumerElementsOf } from '../contexts/context-readers.ts';
import { mergeValues, resolve } from '../resolution/traced-values.ts';
import { contextRead } from '../contexts/context-shapes.ts';
import { pagesOf, watchOf } from '../operations/definition-operations.ts';
import { callResult } from '../returns/returned-values.ts';
import { reducerOf } from '../operations/reducer-calls.ts';
import { carriedAt, holdsGenericData, parameterDataType } from '../owners/parameter-types.ts';
import { compatible, heldWithin, placedObject, returnsOf } from '../resolution/lost-reads.ts';
import { nestedPath, refetchFromOf } from '../operations/pages-operations.ts';
import { pageValue } from '../resolution/pages-data.ts';
import { isArrayCallback } from '../hoisting/page-parameters.ts';
import { callbackOf } from '../owners/callbacks-given.ts';
import { isListValue, memberOf } from '../resolution/member-types.ts';
import { isReduceAccumulator } from '../packages/selected-types.ts';
import { fillsOf } from './list-fills.ts';
import { accumulatorFills } from './container-puts.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { heldTypenames } from '../resolution/loose-values.ts';
import { isGenericData, recordSlots, typeParameterOf } from '../owners/record-slots.ts';
import { entryOf } from '../owners/entries.ts';
import { slotTarget } from '../owners/owner-guards.ts';
import { rowsOf } from '../packages/structured-data.ts';

export function bindingMember(mod: ModuleAnalysis, element: Ast.BindingElement, source: Value, typenames: readonly string[], name: string): Value {
  if (name !== '__typename' && !typenames.some((typename) => mod.schema.field(typename, name))) {
    return (mayCarry(mod, element.name ?? element) ? addedMember(mod, source, name) : undefined) ?? EMPTY;
  }
  if (!source.targets.length) {
    untraceable(mod, element, source.why, element, name);
    return source.why === REPORTED ? { targets: EMPTY.targets, why: REPORTED } : EMPTY;
  }
  return fieldValue(mod, selectField(mod, source.targets, typenames, name, element), element);
}

/** What a field read selects; nothing, already reported, when its arguments were rejected. */
export function fieldValue(mod: ModuleAnalysis, targets: readonly Target[], access: Ast.Node): Value {
  return !targets.length && mod.rejectedFields.has(keyOf(access)) ? { targets, why: REPORTED } : { targets };
}

export function resolveParameter(mod: ModuleAnalysis, parameter: Ast.ParameterDeclaration): Value {
  const fn = parameter.parent as FnNode;
  if (!isFnNode(mod, fn)) return EMPTY;
  // memo's comparator: React gives it the component's props, which the compiler does not follow there (see `comparatorWhy`).
  const compared = comparatorWhy(mod, fn);
  if (compared) return { targets: EMPTY.targets, why: compared };
  // A function written where a form, or a method or hook of one, is given it (`handleSubmit((values) => ...)`): what the
  // form gives it (see `formValue`).
  const formSite = isFunctionLiteral(mod, fn) || fn.kind === mod.kind.FunctionDeclaration ? formCallbackSite(mod, fn) : undefined;
  const form = formSite && formSiteOf(mod, formSite);
  if (form) return formValue(mod, typeAt(mod, parameter), form.made, form.keys, parameter, 0);
  // A function of `startPages()` whose shape is wrong (TACTIQL1063): that error is why its reads have no query.
  if (mod.rejectedPages.has(keyOf(fn))) return { targets: EMPTY.targets, why: REPORTED };

  // `setSelected((previous) => ...)`: the state as it was.
  const state = same(fn.parameters[0], parameter) ? updatedState(mod, fn) : undefined;
  if (state) return resolveBindingElement(mod, state);
  // The reducer of a `useReducer` the compiler follows: the state as it was, and what `dispatch` is given.
  const reduced = reducerParameter(mod, fn, parameter);
  if (reduced) return reduced;

  // `<Ctx.Consumer>{(value) => ...}</Ctx.Consumer>`: what the context holds, read like useContext(Ctx).
  const consumers = consumerElementsOf(mod, fn);
  if (consumers.length) {
    if (!same(fn.parameters[0], parameter)) return EMPTY;
    return mergeValues(mod, consumers.map((consumer) => contextRead(mod, consumer) ?? EMPTY));
  }

  // The listener of `api.watch(def, arg, (state) => ...)`: `state.data` is what the
  // definition's callback returns, read like the result of `startQuery(def, arg)`.
  const watched = watchOf(mod, fn);
  if (watched) {
    if (!same(fn.parameters[0], parameter)) return EMPTY;
    const { call, use } = watched;
    const data = lazyValue(() => (use.fn ? callResult(mod, call, use.fn) ?? EMPTY : { targets: EMPTY.targets, why: REPORTED }));
    return { targets: EMPTY.targets, lazy: new Map([['data', data]]) };
  }

  // A reducer's event comes from its subscription; its previous value is whatever
  // it returned before, which is what the subscription call evaluates to.
  const subscription = reducerOf(mod, fn);
  if (subscription) {
    const index = fn.parameters.findIndex((candidate) => same(candidate, parameter));
    const typenames = carriedAt(mod, parameter);
    if (index > 1 || !typenames.length) return EMPTY;
    const { call, executor } = mod.operationMeta.get(subscription)!;
    const event = executor!.target;
    const previous = index === 0 ? resolve(mod, call) : undefined;
    // While the call itself is being resolved, the previous value adds nothing yet.
    if (previous === CYCLE) return CYCLE;
    const source = previous ? previous.targets : event ? [{ set: event, root: subscription }] : [];
    const targets = compatible(mod, source, typenames);
    return targets.length ? { targets } : EMPTY;
  }

  // `startPages()`: the page function reads from the query root; the second function
  // gets what the page function returns. The page parameter is never schema data.
  const pages = pagesOf(mod, fn);
  if (pages) {
    // Schema data as the page parameter is an error of its own (see `checkPages`).
    if (!same(fn.parameters[0], parameter)) return pages.role === 0 && carriedAt(mod, parameter).length ? { targets: EMPTY.targets, why: REPORTED } : EMPTY;
    const nested = pages.meta.nested;
    if (pages.role === 0 && nested) {
      // Read twice: where the function reads `source` (page one, with the parent), and
      // in the pages operation under the refetch path (every later page).
      const source = resolve(mod, nested.source);
      const path = nestedPath(mod, pages.operation, pages.meta);
      const entity = path && path.entity !== pages.operation.set ? [{ set: path.entity, root: pages.operation }] : [];
      // A source the compiler cannot read page one from is TACTIQL1169 (see `buildNestedPath`): reads stay quiet.
      if (!source.targets.length && !path) return { targets: EMPTY.targets, why: REPORTED };
      if (path?.via === 'root') return { targets: [...source.targets, { set: pages.operation.set, root: pages.operation }] };
      return { targets: [...source.targets, ...entity], why: source.why };
    }
    if (pages.role === 0) return { targets: [{ set: pages.operation.set, root: pages.operation }] };
    return pageValue(mod, pages.meta);
  }

  // `refetchFrom: (query) => ...` of a nested feed reads from the root of its pages operation.
  const refetchFrom = refetchFromOf(mod, fn);
  if (refetchFrom) return same(fn.parameters[0], parameter) ? { targets: [{ set: refetchFrom.operation.set, root: refetchFrom.operation }] } : EMPTY;

  // Objects a page function returns, handed to an array callback: `feed.pages.map((page) => page.list)`.
  if (same(fn.parameters[0], parameter) && isArrayCallback(mod, fn)) {
    const member = calleeMember(mod, (fn.parent as Ast.CallExpression).expression)!;
    const list = member.name !== undefined && !member.name.startsWith('reduce') ? resolve(mod, member.receiver) : undefined;
    if (list?.page) return list;
  }

  const callback = callbackOf(mod, fn);
  if (!callback) {
    const loose = itemTypedLoosely(mod, fn, parameter);
    if (loose) return loose;
  }
  if (callback?.why === REPORTED) return { targets: EMPTY.targets, why: REPORTED };
  if (callback?.why) {
    // Reported once, at the callback, rather than at each read.
    reportAt(mod, 'error', codes.callbackData, parameter, `Cannot tell which query the data in "${textOf(mod, parameter.name)}" comes from: ${callback.why}.`,
      { recipe: 'type-callback-parameter' });
    return { targets: EMPTY.targets, why: REPORTED };
  }
  if (callback && !callback.bound) {
    // (A parameter typed by the fields it reads is the data the place it is handed to gives it, see `parameterDataType`.)
    const given = parameterDataType(mod, fn, parameter);
    const typenames = mod.facts.carried(given);
    // The accumulator of a `reduce` is also what the callback returned before (`(list, todo) => list.concat(todo.author)`).
    const member = same(fn.parameters[0], parameter) && fn.parent?.kind === mod.kind.CallExpression
      ? calleeMember(mod, (fn.parent as Ast.CallExpression).expression)
      : undefined;
    const accumulated = member?.name?.startsWith('reduce') && same((fn.parent as Ast.CallExpression).arguments[0], fn) && isListValue(mod, member.receiver)
      ? returnsOf(mod, fn)
      : [];
    // And what the callback puts into it (`(acc, todo) => { acc[todo.id] = todo; return acc; }` from `{}`).
    const put = accumulated.length && isReduceAccumulator(mod, parameter)
      ? fillsOf(mod, parameter.name as Ast.Identifier, (parameter.name as Ast.Identifier).text, undefined, true)
      : accumulated.length && isReduceAccumulator(mod, parameter, true) ? accumulatorFills(mod, parameter) : undefined;
    if (typeof put === 'string') return { targets: EMPTY.targets, why: put };
    const cycles = mod.cycles;
    const source = rowsOf(mod, callback.sources ?? [], [...accumulated, ...(put ?? [])]);
    const sources = source.targets;
    // A parameter typed as the data, given objects the code made around it (react-select's groups,
    // `options={[{ label: 'Todos', options: todos }]}`): the library hands it the data inside, wherever that is in them.
    if (!sources.length && (source.members || source.lazy) && typenames.length && mod.facts.direct(withoutNullish(mod, given)).length) {
      const inside = heldWithin(mod, source, typenames, fn, 0);
      if (inside.length) return { targets: inside };
    }
    // Objects the code made around the data, with no data of their own (tuples kept by position): each item has their members.
    if (source.page && !sources.length && (source.members || source.lazy) && same(fn.parameters[0], parameter)) return source;
    // In a generic function, the items of a list it is given (`a.map((item) => ...)` in `zip<A, B>(a: A[], ...)`): whatever the caller passes.
    if (!sources.length && source.param && !source.members && !source.lazy && !accumulated.length) return { targets: EMPTY.targets, param: source.param };
    if (typenames.length) {
      // A pair or tuple of data and boxes of it (`[author, items]` of a `Map.groupBy`): what the boxes hold too.
      const type = given;
      const held = mod.facts.direct(withoutNullish(mod, type)).length ? typenames : heldTypenames(mod, type);
      const targets = compatible(mod, sources, held);
        // Resolved again from inside what the callback returns: what it holds is still being found.
      if (!targets.length && accumulated.length && mod.cycles !== cycles) return CYCLE;
      // Elements of data that cannot be traced (what an out-of-sight `getRows()` returns, a rejected field call): the reads say why.
      return targets.length ? { targets } : source.why ? { targets, why: source.why } : EMPTY;
    }
    // Objects the code made around the data (`todos.map((todo) => ({ todo }))`): each item has their members.
    if (source.page && !source.targets.length && same(fn.parameters[0], parameter)) return source;
    // An object of data (`renderItem={({ item }) => ...}`): each property reads from
    // the data passed alongside that it can hold.
    const lazy = new Map<string, Lazy<Value>>();
    // Given objects the code made with no data of their own (`rowProps={{ todos }}` beside a package's callback): each member
    // is what is written at that name in them, every one of them; by type only where nothing is written there.
    // (Each an object written there, or a `const` of one that is only placed, see `placedObject`: not a list of them, whose
    // items count as made only where the list's resolution says so, `page`, returned above.)
    const made = !sources.length && (source.members || source.lazy) && !!callback.sources?.length && callback.sources.every((node) =>
      skipOuter(mod, node).kind === mod.kind.ObjectLiteralExpression || placedObject(mod, node));
    for (const slot of recordSlots(mod, given)) {
      lazy.set(slot.name, framed(() => {
        const written = made && (source.members?.has(slot.name) || source.lazy?.has(slot.name) || source.computed || source.open)
          ? memberOf(mod, source, slot.name, parameter, undefined) : undefined;
        if (written) return written;
        const targets = compatible(mod, sources, slot.carried);
        return targets.length ? { targets } : source.why ? { targets, why: source.why } : EMPTY;
      }));
    }
    if (lazy.size) return { targets: EMPTY.targets, lazy };
    // Objects around the data deeper down (`{ inner: { todo } }`): a box of what it can hold, read like a library's.
    const held = heldTypenames(mod, given);
    const boxed = held.length ? compatible(mod, sources, held) : [];
    return boxed.length ? { targets: boxed } : held.length && source.why ? { targets: boxed, why: source.why } : EMPTY;
  }

  const index = fn.parameters.findIndex((candidate) => same(candidate, parameter));
  const entry = entryOf(mod, fn);
  // A value of a type parameter (`<T>(t: T) => ({ item: t })`, `items: readonly T[]`):
  // whatever the caller passes, which a summary of what the function returns hands back to it.
  if (!entry && index >= 0 && (typeParameterOf(mod, fn, parameter) ||
      (!!fn.typeParameters?.length && !parameter.dotDotDotToken && (isGenericData(mod, typeAt(mod, parameter)) || holdsGenericData(mod, typeAt(mod, parameter)))))) {
    return { targets: EMPTY.targets, param: { fn, index, path: [] } };
  }
  if (!entry || index < 0) return EMPTY;
  const param: ParamPath = { fn, index, path: [] };
  const whole = entry.slots.some((slot) => slot.index === index && !slot.path.length);
  return whole ? { targets: slotTarget(mod, param) } : { targets: EMPTY.targets, param };
}

