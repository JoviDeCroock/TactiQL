/**
 * Data put where the type is `any` or holds one: a declaration, a cast, a state, a setter handed on (TACTIQL1160).
 */
import type { CallLike, FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { holdsDeep } from '../contexts/context-shapes.ts';
import { typeAt } from '../checker-access.ts';
import { primitiveType } from '../module/captures.ts';
import { shortText } from '../provenance.ts';
import { isFunctionLiteral, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { importNote } from '../spreads/handed-functions.ts';
import { reducerFunction, setterNames } from '../bindings/reducers.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { stateOfSetter } from '../bindings/state-changes.ts';
import { carriedAt } from '../owners/parameter-types.ts';

/** An object type, or a union or intersection with one: what may hold schema data under a structural type. */
export function isObjectish(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  if (type.flags & TypeFlags.Object) return !mod.facts.callSignaturesOf(type).length;
  if (!(type.flags & (TypeFlags.Union | TypeFlags.Intersection))) return false;
  return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => isObjectish(mod, member));
}

/** Types that give no typed reads: nothing needs to be selected for them. */
/** A list of loosely typed items (`readonly unknown[]`, a hook's dependency list): nothing in it can be read either. */
/**
 * Whether `any` stands in a type at the place of what is put there, or below it through lists, tuples, type arguments
 * and the members of an object type (`readonly any[]`, `[any]`, `Promise<any>`, `Map<string, any>`, `{ items: any[] }`;
 * an alias is the type it names). What is read of schema data through it is read untyped (TACTIQL1160). `unknown` is not:
 * it is read only after a narrowing or a cast, the place then.
 *
 * Members are the data's places only in an object type of the project: not those of a library type (Promise's `then`,
 * an array's methods: their type arguments and elements are followed instead) or of the generated module (a scalar
 * typed `any` is what the schema says), not a method or a member typed as a function (what it is given is another
 * place, followed where it is called), and not an index signature (`{ [k: string]: any }` reads by name: TACTIQL1013).
 * Given `source`, the type of what is put there, only the members it has and holds schema data in are followed (a
 * scalar under `any` loses no field; a member the data does not have holds none of it).
 */
export function anyStands(mod: ModuleAnalysis, type: Sync.Type, source?: Sync.Type, seen = new Set<Sync.Type>(), depth = 0): boolean {
  const { TypeFlags, ObjectFlags, SymbolFlags, SignatureKind, IndexKind } = mod.host.backend.sync;
  if (type.flags & TypeFlags.Any) return true;
  if (depth > 6 || seen.has(type)) return false;
  seen.add(type);
  if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
    return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => anyStands(mod, member, source, seen, depth + 1));
  }
  if (!(type.flags & TypeFlags.Object)) return false;
  const flags = (type as Sync.ObjectType).objectFlags;
  if (flags & ObjectFlags.Reference) {
    const list = mod.facts.isList(type);
    const item = list && source ? mod.checker.getIndexTypeOfType(withoutNullish(mod, source), IndexKind.Number) : undefined;
    if (dataArguments(mod, type).some((argument) => anyStands(mod, argument, item, seen, depth + 1))) return true;
    if (list) return false;
  }
  const declarations = type.getSymbol()?.declarations ?? [];
  if (!(flags & ObjectFlags.Mapped) && declarations.some((declaration) => isExternalPath(declaration.path) || declaration.path === mod.host.generatedPath)) return false;
  const properties = mod.checker.getPropertiesOfType(type).filter((property) => !(property.flags & SymbolFlags.Method));
  const types = mod.facts.typesOfSymbols(properties);
  return properties.some((property, index) => {
    const at = types[index]!;
    if (mod.checker.getSignaturesOfType(withoutNullish(mod, at), SignatureKind.Call).length) return false;
    if (!source) return anyStands(mod, at, undefined, seen, depth + 1);
    const own = mod.facts.propertySymbol(withoutNullish(mod, source), property.name);
    const below = own && mod.facts.typesOfSymbols([own])[0];
    return !!below && holdsDeep(mod, below, 0) && anyStands(mod, at, below, seen, depth + 1);
  });
}

/**
 * The type arguments of a reference that hold what is put in it: each of a list or tuple, the first of an iterable or
 * iterator (`Iterable<T, TReturn = any, TNext = any>`: what it returns at the end and is given are no data), every
 * one of another.
 */
export function dataArguments(mod: ModuleAnalysis, type: Sync.Type): readonly Sync.Type[] {
  const all = mod.facts.typeArguments(type);
  if (mod.facts.isList(type)) return all;
  const name = type.getSymbol()?.name ?? '';
  return /^(?:Async)?(?:Iterable|Iterator|IterableIterator|Generator)$|^(?:Array|Map|Set|String|RegExpString)Iterator$/.test(name) ? all.slice(0, 1) : all;
}

/**
 * A place whose type says nothing the code wrote: `satisfies` checks a type and leaves the value's own; a destructuring
 * without annotation (`const [todo] = await Promise.all(...)`) gives its initializer a type of `any`s from its pattern.
 */
export function anyQuietPlace(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  let at = node;
  while (at.parent && (at.parent.kind === k.ParenthesizedExpression || at.parent.kind === k.AwaitExpression)) at = at.parent;
  const parent = at.parent;
  if (parent?.kind === k.SatisfiesExpression) return true;
  if (parent && (parent.kind === k.VariableDeclaration || parent.kind === k.BindingElement || parent.kind === k.Parameter)) {
    const declaration = parent as Ast.VariableDeclaration;
    return same(declaration.initializer, at) && !declaration.type &&
      (declaration.name.kind === k.ObjectBindingPattern || declaration.name.kind === k.ArrayBindingPattern);
  }
  return false;
}

/**
 * For `sinkFlows`: a place typed `any` without the word `any` on a const or a cast (`checkAnyTyped` reports those): a
 * const or cast typed by an alias of it, or a return from a function with a return type.
 */
export function anyByName(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const parent = node.parent;
  if (!parent) return false;
  if (parent.kind === k.VariableDeclaration) {
    const type = (parent as Ast.VariableDeclaration).type;
    return !!type && type.kind !== k.AnyKeyword;
  }
  if (parent.kind === k.AsExpression || parent.kind === k.TypeAssertionExpression) {
    let outer = parent.parent;
    while (outer?.kind === k.ParenthesizedExpression) outer = outer.parent;
    // (`x as Loose as Todo` is a cast on the way to another type: TACTIQL1001.)
    if (outer && (outer.kind === k.AsExpression || outer.kind === k.TypeAssertionExpression || outer.kind === k.SatisfiesExpression)) return false;
    return (parent as Ast.AsExpression).type.kind !== k.AnyKeyword;
  }
  if (parent.kind === k.ReturnStatement || (parent.kind === k.ArrowFunction && same((parent as Ast.ArrowFunction).body, node))) {
    let fn: Ast.Node | undefined = parent;
    while (fn && fn.kind !== k.FunctionDeclaration && fn.kind !== k.FunctionExpression && fn.kind !== k.ArrowFunction &&
      fn.kind !== k.MethodDeclaration && fn.kind !== k.GetAccessor) fn = fn.parent;
    return !!(fn as Ast.SignatureDeclaration | undefined)?.type;
  }
  return false;
}

/**
 * Schema data put where its type has `any` in place of it or of data inside it (TACTIQL1160): a cast, an annotation, a
 * parameter, a return type. The fields read from it after that are not followed. Reported at the place, once.
 */
export function anyInside(mod: ModuleAnalysis, site: Ast.Node): void {
  mod.anyPending.push(site);
}

/** `anyInside`'s reports, where no other error is already on the place (TACTIQL1352 for a library's `any[]`). */
export function reportAnyInside(mod: ModuleAnalysis): void {
  const pending = mod.anyPending;
  mod.anyPending = [];
  for (const site of pending) {
    const start = site.getStart(mod.sourceFile);
    if (mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' &&
      ((diagnostic.start >= start && diagnostic.end <= site.end) || (diagnostic.start <= start && diagnostic.end >= site.end && diagnostic.code !== codes.typedAny)))) continue;
    anyInsideNow(mod, site);
  }
}

function anyInsideNow(mod: ModuleAnalysis, site: Ast.Node): void {
  const k = mod.kind;
  let at = site;
  while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
  const parent = at.parent;
  const own = mod.checker.typeToString(typeAt(mod, site));
  const place = mod.checker.getContextualType(at as Ast.Expression);
  const given = place ? mod.checker.typeToString(place) : 'a type with any in it';
  const objects = !place || !primitiveType(mod, place) && !(place.flags & mod.host.backend.sync.TypeFlags.Never);
  const lost = `"${shortText(mod, site)}" is schema data (${own}) typed ${given} here, ${objects ? 'where any stands for it or for data inside it' : 'a type no object has'}, ` +
    'so the fields read from it after that cannot be followed back to the query and are not fetched.';
  if (parent && (parent.kind === k.AsExpression || parent.kind === k.TypeAssertionExpression)) {
    const cast = parent as Ast.AsExpression;
    const removed = parent.kind === k.TypeAssertionExpression ? { start: cast.getStart(mod.sourceFile), end: at.getStart(mod.sourceFile) } : { start: at.end, end: cast.end };
    reportAt(mod, 'error', codes.typedAny, cast, `${lost} Remove the cast; to name its type, use ${own}${importNote(mod, own, mod.file)}.`,
      { recipe: 'remove-any', fix: { description: 'Remove the cast', edits: [{ file: mod.file, ...removed, text: '' }] } });
    return;
  }
  if (parent?.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).type) {
    const declaration = parent as Ast.VariableDeclaration;
    reportAt(mod, 'error', codes.typedAny, declaration.type!, `${lost} Remove the annotation, or type it as ${own}${importNote(mod, own, mod.file)}.`,
      { recipe: 'remove-any', fix: { description: 'Remove the annotation', edits: [{ file: mod.file, start: declaration.name.end, end: declaration.type!.end, text: '' }] } });
    return;
  }
  const argument = !!parent && (parent.kind === k.CallExpression || parent.kind === k.NewExpression) &&
    !!(parent as Ast.CallExpression).arguments?.some((each) => same(each, at));
  // Typed so by type arguments written at the call (`useState<readonly any[]>(todo.steps)`): those are what to change.
  const written = argument && (parent as Ast.CallExpression).typeArguments?.some((each) => anyStands(mod, typeAt(mod, each)));
  reportAt(mod, 'error', codes.typedAny, at,
    `${lost} ${written ? `Leave the type arguments out, or write ${own} in them` : argument ? `Type the parameter as ${own}` : `Type it as ${own}`}${importNote(mod, own, mod.file)}.`,
    { recipe: argument && !written ? 'type-parameter' : 'remove-any' });
}

/**
 * Schema data given to the setter of a `useState` or the `dispatch` of a `useReducer` of this module where the state's
 * type, or the reducer's action, has `any` in place of it or of data inside it (`useState<any>(null)`, then
 * `setPicked(todo)`; `useState(null as any)`; an index typed any, `Record<string, any>`): the fields read from the
 * state are read untyped, so not followed (TACTIQL1160). Also what an updater returns (`setPicked(() => todo)`).
 */
export function checkAnyState(mod: ModuleAnalysis, calls: readonly CallLike[]): void {
  const k = mod.kind;
  for (const call of calls) {
    if (call.kind !== k.CallExpression) continue;
    const callee = skipOuter(mod, (call as Ast.CallExpression).expression);
    const argument = (call as Ast.CallExpression).arguments[0];
    // (By name first: the checker is asked only of calls that may be a setter's, given data.)
    if (!argument || argument.kind === k.SpreadElement || callee.kind !== k.Identifier || !setterNames(mod).has((callee as Ast.Identifier).text)) continue;
    const given = skipOuter(mod, argument);
    const values = isFunctionLiteral(mod, given) ? returnsOf(mod, given as FnNode) : [argument];
    const found = values.map((value) => ({ value, data: placedData(mod, value) })).filter((each) => !!each.data);
    if (!found.length) continue;
    const state = stateOfSetter(mod, callee);
    if (!state) continue;
    for (const { value, data } of found) {
      // (What an updater returns where the setter takes `any`: the function itself is put there.)
      const place = mod.checker.getContextualType(value as Ast.Expression) ?? (same(value, argument) ? undefined : mod.checker.getContextualType(argument as Ast.Expression));
      if (!place) continue;
      const indexed = !anyStands(mod, place, typeAt(mod, value)) && anyIndexed(mod, place);
      if (!indexed && !anyStands(mod, place, typeAt(mod, value))) continue;
      mod.anyStateCalls.add(keyOf(call));
      reportAnyState(mod, callee as Ast.Identifier, state, value, data!, indexed);
      break;
    }
  }
}

/**
 * A setter or dispatch of a state of this module typed with `any`, handed on where it is given schema data
 * (`<Row onPick={setPicked} />` with `onPick: (todo: Todo) => void`): what it is given is read from the state untyped
 * (TACTIQL1160), as when it is called here with the data (see `checkAnyState`).
 */
export function checkHandedSetters(mod: ModuleAnalysis): void {
  const k = mod.kind;
  const names = setterNames(mod);
  if (!names.size) return;
  const { SignatureKind } = mod.host.backend.sync;
  const handed: Ast.Identifier[] = [];
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.Identifier) {
      if (!names.has((node as Ast.Identifier).text)) return;
      let at: Ast.Node = node;
      while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
      const parent = at.parent;
      if (!parent) return;
      if ((parent.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) ||
          ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && !same((parent as Ast.CallExpression).expression, at)) ||
          (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, at)) ||
          parent.kind === k.ShorthandPropertyAssignment) handed.push(node as Ast.Identifier);
      return;
    }
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
  for (const reference of handed) {
    const state = stateOfSetter(mod, reference);
    if (!state?.state?.name) continue;
    const held = typeAt(mod, state.state.name);
    if (!anyStands(mod, held) && !anyIndexed(mod, held)) continue;
    const place = mod.checker.getContextualType(reference as Ast.Expression);
    const signature = place && mod.checker.getSignaturesOfType(withoutNullish(mod, place), SignatureKind.Call)[0];
    const given = signature && signature.getParameters().length ? mod.facts.parameterType(signature, 0) : undefined;
    const carried = given ? mod.facts.carried(withoutNullish(mod, given)) : [];
    if (!given || !carried.length) continue;
    // (Where another error stands, TACTIQL1055 for a component of the project that calls it: that one's fix comes first.)
    const start0 = reference.getStart(mod.sourceFile);
    if (mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= start0 && diagnostic.end >= reference.end)) continue;
    const named = state.state.name.kind === k.Identifier ? `"${textOf(mod, state.state.name)}"` : 'the state';
    const own = mod.checker.typeToString(given);
    const made = state.made;
    const written = made.typeArguments?.length === 1 ? textOf(mod, made.typeArguments[0]!) : undefined;
    let at: Ast.Node = reference;
    while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
    const where = at.parent?.kind === k.JsxExpression ? `<${shortText(mod, (at.parent.parent!.parent!.parent as Ast.JsxOpeningElement).tagName)} ${textOf(mod, (at.parent.parent as Ast.JsxAttribute).name)}>`
      : at.parent?.kind === k.CallExpression || at.parent?.kind === k.NewExpression ? `${shortText(mod, (at.parent as Ast.CallExpression).expression)}()` : 'an object';
    const start = made.arguments[0] ? textOf(mod, made.arguments[0]).replace(/\s+as\s+any$/, '') : '';
    const type = state.hook === 'useState' && (written === undefined || written === 'any') ? `${own}${start === 'null' && !/\bnull\b/.test(own) ? ' | null' : !start && !/\bundefined\b/.test(own) ? ' | undefined' : ''}` : undefined;
    reportAt(mod, 'error', codes.typedAny, reference,
      `"${reference.text}" is handed to ${where}, which gives it schema data (${own}), and the state ${named} is typed ` +
        `${written ?? mod.checker.typeToString(held)}, where any stands for it or for data inside it, so the fields read from ${named} cannot be followed back to ` +
        `the query and are not fetched. ${type ? `Type the state by the data: ${textOf(mod, made.expression)}<${type}>(${start})` : `Write ${own} where any stands in the state's type`}` +
        `${importNote(mod, own, mod.file)}.`, { recipe: 'remove-any' });
  }
}

/** Whether `checkAnyState` reported a call: TACTIQL1352 does not say it again. */
export function anyStateCall(mod: ModuleAnalysis, node: Ast.Node): boolean {
  return mod.anyStateCalls.has(keyOf(node));
}

/**
 * The schema data a value given to a state puts in it: the value itself, or a member or item of an object or list
 * written there (`{ todo }`, `[...todos]`), either branch of a condition or a default, also cast to another type (`todo as
 * Todo`, `todo satisfies Todo`). Not what is cast to `any` (`checkAnyTyped`'s) and not a key (`[todo.id]: true`).
 */
function placedData(mod: ModuleAnalysis, value: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  let node = value;
  while (node.kind === k.ParenthesizedExpression) node = (node as Ast.ParenthesizedExpression).expression;
  if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression || node.kind === k.SatisfiesExpression) {
    const { expression, type } = node as Ast.AsExpression | Ast.SatisfiesExpression;
    return type.kind === k.AnyKeyword ? undefined : placedData(mod, expression);
  }
  if (node.kind === k.ObjectLiteralExpression) {
    for (const property of (node as Ast.ObjectLiteralExpression).properties) {
      const inside = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined;
      const found = inside && placedData(mod, inside);
      if (found) return found;
    }
    return undefined;
  }
  if (node.kind === k.ArrayLiteralExpression) {
    for (const element of (node as Ast.ArrayLiteralExpression).elements) {
      const found = placedData(mod, element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element);
      if (found) return element.kind === k.SpreadElement ? node : found;
    }
    return undefined;
  }
  if (node.kind === k.ConditionalExpression) {
    return placedData(mod, (node as Ast.ConditionalExpression).whenTrue) ?? placedData(mod, (node as Ast.ConditionalExpression).whenFalse);
  }
  if (node.kind === k.BinaryExpression) {
    const operator = (node as Ast.BinaryExpression).operatorToken.kind;
    if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) {
      return placedData(mod, (node as Ast.BinaryExpression).left) ?? placedData(mod, (node as Ast.BinaryExpression).right);
    }
    // (`setPicked((log(), todo))`, `setPicked(last = todo)`.)
    if (operator === k.CommaToken || operator === k.EqualsToken) return placedData(mod, (node as Ast.BinaryExpression).right);
    return undefined;
  }
  return carriedAt(mod, node).length ? node : undefined;
}

/** Whether a type, or a member of it as a union, reads by an index typed any (`Record<string, any>`, `{ [id: string]: any }`). */
export function anyIndexed(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  return members.some((member) => !!(member.flags & TypeFlags.Object) &&
    mod.checker.getIndexInfosOfType(member).some((info) => !!(info.valueType.flags & TypeFlags.Any)));
}

function reportAnyState(mod: ModuleAnalysis, callee: Ast.Identifier, state: { made: Ast.CallExpression; state: Ast.BindingElement | undefined; hook: 'useState' | 'useReducer' },
  value: Ast.Node, data: Ast.Node, indexed: boolean): void {
  const k = mod.kind;
  const { made, hook } = state;
  const shown = (type: Sync.Type) => mod.checker.typeToString(type);
  const own = shown(typeAt(mod, data));
  const named = state.state?.name?.kind === k.Identifier ? `"${textOf(mod, state.state.name)}"` : 'the state';
  const lost = (holder: string) => `"${shortText(mod, data)}" is schema data (${own}) given to ${callee.text}, and ${holder}, where any stands for it or ` +
    `for data inside it, so the fields read from ${named} cannot be followed back to the query and are not fetched.`;
  // The value the state starts with, without a cast to any (`useState(null as any)`).
  const startsWith = (initial: Ast.Node | undefined): string => {
    if (!initial) return '';
    let inner = initial;
    while (inner.kind === k.ParenthesizedExpression) inner = (inner as Ast.ParenthesizedExpression).expression;
    if ((inner.kind === k.AsExpression || inner.kind === k.TypeAssertionExpression) && (inner as Ast.AsExpression).type.kind === k.AnyKeyword) inner = (inner as Ast.AsExpression).expression;
    return textOf(mod, inner);
  };
  const orEmpty = (type: string, initial: Ast.Node | undefined): string => {
    const start = initial && startsWith(initial);
    const empty = !start ? 'undefined' : start === 'null' ? 'null' : start === 'undefined' ? 'undefined' : undefined;
    return empty && !new RegExp(`\\b${empty}\\b`).test(type) ? `${type} | ${empty}` : type;
  };
  // The type to write where `any` is written once (`any[]`, `Record<string, any>`): the data's, or its item's for a list.
  const inPlace = (written: string): string | undefined => {
    if ((written.match(/\bany\b/g) ?? []).length !== 1) return undefined;
    const type = withoutNullish(mod, typeAt(mod, data));
    const item = /\bany\[\]/.test(written) && mod.facts.isList(type) ? mod.checker.getIndexTypeOfType(type, mod.host.backend.sync.IndexKind.Number) : undefined;
    return written.replace(/\bany\b/, item ? shown(item) : own);
  };
  let message: string;
  if (hook === 'useState') {
    const written = made.typeArguments?.length === 1 ? textOf(mod, made.typeArguments[0]!) : undefined;
    const initial = made.arguments[0];
    const valueType = shown(typeAt(mod, value));
    // (The data the whole value where an index stands for it, `Record<string, any>` given a Todo: the data's type.)
    const whole = same(placedData(mod, value), value) || same(data, value);
    const type = written === undefined || written === 'any' || (indexed && whole) ? orEmpty(valueType, initial) : inPlace(written);
    const holder = written !== undefined ? `the state ${named} is typed ${written}` : `the state ${named} is typed ${shown(typeAt(mod, state.state?.name ?? made))} by what it starts with`;
    message = `${lost(holder)} ${type
      ? `Type the state by the data: ${textOf(mod, made.expression)}<${type}>(${startsWith(initial)})${importNote(mod, type, mod.file)}.`
      : `Type the state by the data: write ${own} where any stands in its type${importNote(mod, own, mod.file)}.`}`;
  } else {
    const reducer = made.arguments[0] && reducerFunction(mod, made.arguments[0]);
    const typedAny = (parameter: Ast.ParameterDeclaration) => {
      let found = false;
      const visit = (node: Ast.Node): void => {
        if (node.kind === k.AnyKeyword) found = true;
        else if (!found) node.forEachChild(visit);
      };
      if (parameter.type) visit(parameter.type);
      return found;
    };
    const parameters = reducer?.parameters ?? [];
    const loose = parameters.filter((parameter) => !parameter.type || typedAny(parameter));
    const actionType = shown(typeAt(mod, value));
    const written = parameters.map((parameter, index) => {
      if (!loose.includes(parameter)) return textOf(mod, parameter);
      const type = index === 1 ? actionType : index === 0 ? orEmpty(actionType, made.arguments[1]) : undefined;
      return type ? `${textOf(mod, parameter.name)}: ${type}` : textOf(mod, parameter);
    });
    const holder = loose.length ? `the reducer's ${loose.map((parameter) => `"${textOf(mod, parameter.name)}"`).join(' and ')} ${loose.length > 1 ? 'are' : 'is'} typed any`
      : `the reducer's action is typed ${shown(mod.checker.getContextualType(value as Ast.Expression) ?? typeAt(mod, value))}`;
    message = `${lost(holder)} ${loose.length && parameters.length <= 2
      ? `Type the reducer's parameters by the data: (${written.join(', ')})${importNote(mod, actionType, mod.file)}.`
      : loose.length ? `Type the reducer's parameters by the data, with ${own} where any stands${importNote(mod, own, mod.file)}.`
        : `Write ${own} where any stands in the action's type${importNote(mod, own, mod.file)}.`}`;
  }
  reportAt(mod, 'error', codes.typedAny, data, message, { recipe: 'remove-any' });
}

