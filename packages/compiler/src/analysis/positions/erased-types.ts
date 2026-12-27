/**
 * Arguments whose type does not say the data is in them, getters among them, and what is reported there.
 */
import type { CallLike, FnNode, GetterReader, SinkContext } from '../analysis-types.ts';
import { CALLED, ELEMENT } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf } from '../../shared/node-keys.ts';
import { type Origin, type Origins, whyAny } from './untyped-calls.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { looseData, looselyTyped } from '../packages/loose-places.ts';
import { isCallLike, isFunctionLiteral, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, signatureOf, symbolAt, typeAt } from '../checker-access.ts';
import { constraintOf, withoutNullish } from '../callbacks/expected-types.ts';
import { unionMembers } from '../packages/row-types.ts';
import { spreadItems } from '../spreads/returned-items.ts';
import { anyStands } from '../packages/any-places.ts';
import { propertyValues } from '../spreads/held-values.ts';
import { libraryType } from '../writes/opaque-calls.ts';
import { primitiveType } from '../module/captures.ts';
import { isConstName } from '../bindings/assignments.ts';
import { functionsCalled } from '../callbacks/function-values.ts';
import { boundOf } from '../places/called-writes.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { visitQueryReturns } from '../returns/consumers.ts';
import { functionName, nameOfProperty } from '../module-syntax.ts';
import { shortText } from '../provenance.ts';
import { foreignText } from '../places/storage.ts';
import { holdsInMembers, importNote } from '../spreads/handed-functions.ts';
import { resolve } from '../resolution/traced-values.ts';
import { dataReach, type DataReach } from './data-reach.ts';
import { erasure } from './flow-positions.ts';
import { untraceable } from '../resolution/untraced-reasons.ts';

/** Project origins only when a later unknown needs them. A list's
 * items have the same member paths in a function's return summary. */
function originsAt(values: Origins | undefined, key: string, project: (value: Ast.Node) => readonly Origin[]): Origins | undefined {
  return values && (() => values().flatMap((value): readonly Origin[] => {
    if (!('fromQuery' in value)) return project(value);
    if (key === ELEMENT) return [value];
    return value.fromQuery[0] === key ? [{ fromQuery: value.fromQuery.slice(1) }] : [];
  }));
}

/** How many types are compared with a place's before `dataReach` is asked: most values are done by then, in fewer requests than it takes. */
const FEW = 16;
/** How many members down a path is still followed to where the data is. */
const DEEP = 24;

/** The pairs of types one comparison has made (never twice), and how deep it is in them. */
interface Walk {
  readonly seen: Set<string>;
  depth: number;
}

/**
 * Where the declared type of a context or parameter replaces query data with
 * any. Compare corresponding members: a scalar under any loses no fields, and
 * a typed sibling does not account for a second, untyped copy of the data.
 */
export function erasedDataPath(mod: ModuleAnalysis, 
  provided: Sync.Type,
  declared: Sync.Type,
  values: Origins | undefined,
  overwritten?: ReadonlySet<string>,
  walk: Walk = { seen: new Set(), depth: 0 },
  outer: readonly number[] = [],
  typeOnly = false,
): string | undefined {
  const { TypeFlags, IndexKind } = mod.host.backend.sync;
  const { seen } = walk;
  if (provided.id === declared.id) return undefined;
  // The checker has forgotten an unknown's origin. Look back through the
  // values at this member before ruling out an object passed as unknown.
  if (provided.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive) && declared.flags & TypeFlags.Any) {
    // An unknown whose origin matters rules out a type-only answer. Two
    // factories with the same type can return different values here.
    if (typeOnly && values) return '';
    for (const value of values?.() ?? []) {
      if ('fromQuery' in value) return '';
      if (carriedAt(mod, value).length || looseData(mod, value).length) return '';
      // The unknown can hide the whole container (including a function).
      // Recover the type before its cast or annotation and compare again.
      const inner = skipOuter(mod, value);
      const variable = inner.kind === mod.kind.Identifier ? declarationOf(mod, inner) : undefined;
      if (variable && variable.getSourceFile().fileName !== mod.file &&
        getterOrigins(mod, value).some((item) => 'fromQuery' in item)) return CALLED;
      const initial = variable?.getSourceFile().fileName === mod.file && variable.kind === mod.kind.VariableDeclaration
        ? (variable as Ast.VariableDeclaration).initializer : undefined;
      const source = initial ?? inner;
      const key = 'value:' + keyOf(source);
      if (seen.has(key)) continue;
      seen.add(key);
      const lost = erasedDataPath(mod, typeAt(mod, source), declared, () => [source], undefined, walk, outer);
      if (lost !== undefined) return lost;
    }
    return undefined;
  }
  const target = withoutNullish(mod, constraintOf(mod, declared));
  const erased = !!(target.flags & TypeFlags.Any);
  if (!erased && !(target.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union))) return undefined;
  // At a function type without any properties, only the return value can
  // expose a field. Follow non-scalar results below the recursion guard.
  const callable = !erased && !(target.flags & TypeFlags.Union) && mod.facts.callSignaturesOf(target).length > 0;
  if (callable && !mod.checker.getPropertiesOfType(target).length && !mod.checker.getIndexInfosOfType(target).length) {
    if (scalarResults(mod, target)) return undefined;
    const returns = mod.facts.callSignaturesOf(target).map((s) => mod.checker.getReturnTypeOfSignature(s));
    if (mod.facts.callSignaturesOf(provided).every((s) => {
      const from = mod.checker.getReturnTypeOfSignature(s);
      return returns.every((to) => from.id === to.id);
    })) return undefined;
  }
  const source = constraintOf(mod, withoutNullish(mod, provided));
  if (source.id === target.id || !(source.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union))) return undefined;
  const key = `${source.id}:${target.id}`;
  if (seen.has(key)) return undefined;
  // Past the first few types, whether there is anything to find below this one is asked first: the paths can be without end.
  // (Of a type seen beside one that says nothing of what it holds, that it reaches no data is enough here.)
  const reached = (): DataReach => mod.facts.dataReaches.get(source.id) ?? (mod.facts.dataless.has(source.id) ? 'unknown' : dataReach(mod, source));
  const nothingBelow = (reach: DataReach): boolean => reach === 'nothing' || (reach === 'unknown' && !typeOnly && !values?.().length);
  const asked = seen.size >= FEW || mod.facts.dataless.has(source.id) || mod.facts.dataReaches.has(source.id);
  if (asked) {
    const reach = reached();
    if (nothingBelow(reach)) return undefined;
    // (All of it any from here on, data included: named by the path so far, before the stack ends.)
    if (reach === 'data' && erased && walk.depth > DEEP) return '';
  }
  seen.add(key);
  let enclosing = outer;
  const below = (from: Sync.Type, to: Sync.Type, step: string, origins?: Origins): string | undefined => {
    walk.depth++;
    const lost = erasedDataPath(mod, from, to, origins, step ? undefined : overwritten, walk, enclosing, typeOnly);
    walk.depth--;
    return lost === undefined ? undefined : step + lost;
  };
  if (source.flags & TypeFlags.Union || target.flags & TypeFlags.Union) {
    for (const from of unionMembers(mod, [source])) for (const to of unionMembers(mod, [target])) {
      const lost = below(from, to, '', values);
      if (lost !== undefined) return lost;
    }
    return undefined;
  }
  // A tuple's number index is the union of every position. In [Todo, any] it
  // would put a Todo in the untyped slot even when that slot holds a string.
  if (!erased && mod.checker.isTupleType(source) && mod.checker.isTupleType(target)) {
    const items = mod.facts.typeArguments(source);
    const slots = mod.facts.typeArguments(target);
    if (items.length === slots.length) {
      for (const [i, item] of items.entries()) {
        const origins = originsAt(values, String(i), (value) => spreadItems(mod, value)?.slice(i, i + 1) ?? []);
        const lost = below(item, slots[i]!, `[${i}]`, origins);
        if (lost !== undefined) return lost;
      }
      return undefined;
    }
  }
  // An api no value in sight is behind, that a package's class only names in its types (a router typed with its
  // context, `RootRoute<..., { api: Api }>`): what its fields return is no data the class holds.
  if (mod.facts.isApi(source) && !typeOnly && !values?.().length) return undefined;
  if (mod.facts.carried(source).length && (erased || anyStands(mod, target, source))) return '';
  if (!erased && mod.facts.direct(target).length) return undefined;
  if (mod.facts.isList(source)) {
    if (typeOnly && mod.checker.isTupleType(source)) return '';
    const item = mod.checker.getIndexTypeOfType(source, IndexKind.Number);
    const as = erased ? target : mod.checker.getIndexTypeOfType(target, IndexKind.Number);
    const origins = originsAt(values, ELEMENT, (value) => propertyValues(mod, value, ELEMENT).values);
    return item && as ? below(item, as, '[]', origins) : undefined;
  }
  // Promise<T> and Map<K, V> carry their arguments. Following every method of
  // the library instead walks the DOM and an infinite chain of then() results.
  // A recursive generic in the project can also grow a new type at every turn
  // (Tree<T> has a next: Tree<T[]>). On re-entry check its arguments.
  const alias = source.getAliasSymbol();
  const symbol = alias ?? source.getSymbol();
  const parameters = alias ? source.getAliasTypeArguments() : mod.facts.typeArguments(source);
  const library = symbol && libraryType(mod, symbol);
  if (symbol && (library || (parameters.length && outer.includes(symbol.id)))) {
    const into = target.getAliasSymbol() ? target.getAliasTypeArguments() : mod.facts.typeArguments(target);
    for (const [i, parameter] of parameters.entries()) {
      const as = erased ? target : into[i];
      // A promise carries the same query origin through await.
      const lost = as && below(parameter, as, '', source.getSymbol()?.name === 'Promise' ? values : undefined);
      if (lost !== undefined) return lost;
    }
    // A function returned by bind with leading arguments has a signature
    // from the standard library. Its result still belongs to the project.
    if (!library || outer.includes(symbol.id) || !(erased || callable)) return undefined;
  }
  if (symbol && (parameters.length || library)) enclosing = [...outer, symbol.id];
  // A callback hands the data back to its caller.
  if (erased || callable) for (const signature of mod.facts.callSignaturesOf(source)) {
    const result = mod.checker.getReturnTypeOfSignature(signature);
    const returns = erased ? [target] : mod.facts.callSignaturesOf(target).map((s) => mod.checker.getReturnTypeOfSignature(s));
    for (const to of returns) {
      const origins = originsAt(values, CALLED, (value) => getterOrigins(mod, value));
      const lost = below(result, to, CALLED, origins);
      if (lost !== undefined) return lost;
    }
  }
  if (library) return undefined;
  const [properties, indexes] = mod.facts.recordMembers(source);
  for (const index of indexes) {
    const into = erased ? [target] : mod.checker.getIndexInfosOfType(target).map((info) => info.valueType);
    for (const to of into) {
      const lost = below(index.valueType, to, '[key]');
      if (lost !== undefined) return lost;
    }
  }
  let members = properties;
  // Narrowing a large object such as globalThis to one property cannot
  // expose any of the other members through the new type.
  if (!erased && members.length > 16 && !mod.checker.getIndexInfosOfType(target).length) {
    const visible = new Set(mod.checker.getPropertiesOfType(target).map((member) => member.name));
    members = members.filter((member) => visible.has(member.name));
  }
  if (!members.length) return undefined;
  // Asked for each of many members, `dataReach` looks at the same types again: `window as any` has a thousand. One answer for
  // all of them says it of each.
  if (!asked && members.length > FEW && nothingBelow(reached())) return undefined;
  const fields = mod.facts.typesOfSymbols(members);
  // (What a value holds at each of them is looked up by name below.)
  mod.facts.knowProperties(source, members);
  if (!erased) mod.facts.prefetchPropertyTypes(members.filter(({ name }, i) => !overwritten?.has(name) && !(fields[i]!.flags & TypeFlags.Any) && !primitiveType(mod, fields[i]!)), undefined, target);
  for (const [i, member] of members.entries()) {
    if (overwritten?.has(member.name)) continue;
    const field = fields[i]!;
    if (field.flags & TypeFlags.Any || primitiveType(mod, field)) continue;
    const to = erased ? target : mod.facts.propertyType(target, member.name) ?? mod.checker.getIndexTypeOfType(target, IndexKind.String);
    if (!to) continue;
    const origins = originsAt(values, member.name, (value) => propertyValues(mod, value, member.name).values);
    const lost = below(field, to, '.' + member.name, origins);
    if (lost !== undefined) return lost;
  }
  return undefined;
}

/** A query returned by a getter, including one it calls in another module.
 * Keep local returns too: a value from the enclosing scope need not be
 * part of the getter's own operation. */
function getterOrigins(mod: ModuleAnalysis, value: Ast.Node): Origin[] {
  const out: Origin[] = [];
  const found = functionsCalled(mod, boundOf(mod, value)?.fn ?? value);
  // A function forwarding a parameter to an untyped reader can hide
  // the same query data as a caller passing the getter itself.
  const getters = [...found.fns];
  for (const param of found.params) getters.push(...mod.host.bindersOf(param.fn, param.index, param.path, true).fns);
  for (const fn of getters) {
    if (!fn.body) continue;
    const file = fn.getSourceFile().fileName;
    if (isExternalPath(file)) continue;
    if (file === mod.file) out.push(...returnsOf(mod, fn));
    visitQueryReturns(mod, mod.host.summaryFor(fn), [], (fromQuery) => out.push({ fromQuery }));
  }
  return out;
}

/** A later named property replaces that member of an earlier spread. */
export function overwrittenKeys(mod: ModuleAnalysis, expression: Ast.Node): Set<string> | undefined {
  const k = mod.kind;
  const spread = expression.parent;
  if (!spread || (spread.kind !== k.JsxSpreadAttribute && spread.kind !== k.SpreadAssignment)) return;
  const after = new Set<string>();
  for (const item of (spread.parent as Ast.JsxAttributes | Ast.ObjectLiteralExpression).properties) {
    if (item.pos < spread.end || item.kind === k.JsxSpreadAttribute || item.kind === k.SpreadAssignment) continue;
    const { name } = item as Ast.PropertyAssignment;
    const written = mayChange(mod, name) ? undefined : nameOfProperty(mod, name);
    if (written !== undefined) after.add(written);
  }
  return after;
}

/**
 * Whether a key is a variable or a member that can change (`{ ...artist, [key]: x }` with `let key`): TypeScript keeps what
 * it was last seen to be, also past a callback that writes another name to it, so which field it hides is not known.
 */
function mayChange(mod: ModuleAnalysis, name: Ast.Node | undefined): boolean {
  const k = mod.kind;
  if (name?.kind !== k.ComputedPropertyName) return false;
  const key = skipOuter(mod, (name as Ast.ComputedPropertyName).expression);
  if (key.kind !== k.Identifier) return key.kind === k.PropertyAccessExpression && !(typeAt(mod, key).flags & mod.host.backend.sync.TypeFlags.EnumLike);
  const declaration = declarationOf(mod, key);
  return declaration?.kind === k.VariableDeclaration && !isConstName(mod, (declaration as Ast.VariableDeclaration).name);
}

/** A primitive or an unconstrained T exposes no untyped fields to the function body. */
function scalarResults(mod: ModuleAnalysis, type: Sync.Type): boolean {
  return mod.facts.callSignaturesOf(type).every((s) => {
    const result = constraintOf(mod, mod.checker.getReturnTypeOfSignature(s));
    return result.isTypeParameter() || primitiveType(mod, result);
  });
}

/** A callback can return data to the callee without taking any data itself.
 * There is then no parameter fragment to link the caller to a failed read. */
export function noteGetterReader(mod: ModuleAnalysis, node: CallLike, fn: FnNode, declared: Sync.Type, input?: GetterReader['inputs'][number]): void {
  if (!fn.body) return;
  const file = fn.getSourceFile().fileName;
  const last = mod.getterReaders.at(-1);
  if (last && last.site === node.pos && last.start === fn.body.pos && last.file === file) {
    if (input) last.inputs.push(input);
    return;
  }
  const type = withoutNullish(mod, constraintOf(mod, declared));
  const { TypeFlags } = mod.host.backend.sync;
  if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union))) return;
  // The body already checks the actual reads. A non-scalar result is enough
  // to visit it, without expanding the result types of every client method.
  if (!mod.facts.callSignaturesOf(type).some((s) => !primitiveType(mod, mod.checker.getReturnTypeOfSignature(s)))) return;
  mod.getterReaders.push({ file, site: node.pos, start: fn.body.pos, end: fn.body.end, inputs: input ? [input] : [] });
}

/** A direct schema argument is handled by its fragment. A scalar has no fields to lose. */
export function mayEraseInput(mod: ModuleAnalysis, parameter: Ast.ParameterDeclaration, expression: Ast.Node): boolean {
  return isFunctionLiteral(mod, expression) ||
    (!!parameter.dotDotDotToken || !carriedAt(mod, expression).length) && !primitiveType(mod, typeAt(mod, expression));
}

/**
 * A callback's result or a member of an object can carry query data even
 * when the input itself has no fragment slot. Check it against the type
 * the function's body sees, also for an indirect call or an element.
 */
export function checkErasedArgument(mod: ModuleAnalysis, node: CallLike, fn: FnNode, expression: Ast.Node, index: number, prop?: string, item?: Sync.Type): void {
  const { TypeFlags, IndexKind } = mod.host.backend.sync;
  const last = fn.parameters.length - 1;
  const parameter = fn.parameters[Math.min(index, last)];
  if (!parameter || index > last && !parameter.dotDotDotToken) return;
  if (!item && !mayEraseInput(mod, parameter, expression)) return;
  let own = withoutNullish(mod, constraintOf(mod, typeAt(mod, parameter)));
  if (parameter.dotDotDotToken) {
    // The first slots of a rest tuple can have different types. Looking at
    // their union would also put the typed arguments into an untyped slot.
    const slot = mod.checker.isTupleType(own) ? mod.facts.propertyType(own, String(index - last)) : undefined;
    own = slot ?? mod.checker.getIndexTypeOfType(own, IndexKind.Number) ?? own;
  }
  const target = prop === undefined || own.flags & TypeFlags.Any ? own : mod.facts.propertyType(own, prop);
  if (target && target.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive)) noteGetterReader(mod, node, fn, item ?? typeAt(mod, expression), { expression, index, name: prop });
  if (!target || !(target.flags & (TypeFlags.Any | TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection))) return;
  // Many callbacks return a scalar or the parameter's own T. Rule those out
  // once at the parameter before asking for the type of each arrow.
  if (isFunctionLiteral(mod, expression) && target.flags & TypeFlags.Object && scalarResults(mod, target)) return;
  const given = item ?? typeAt(mod, expression);
  if (!(given.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union | TypeFlags.Unknown | TypeFlags.NonPrimitive))) return;
  noteGetterReader(mod, node, fn, target, { expression, index, name: prop });
  // A spread in JSX, createElement, .call or .apply can pass an entire
  // props object here instead of one input per property.
  if (prop === undefined && (!isCallLike(mod, node) || node.arguments?.[index] !== expression) &&
      target.flags & TypeFlags.Object && !mod.facts.callSignaturesOf(target).length && !mod.facts.isList(target)) {
    const members = mod.checker.getPropertiesOfType(target);
    mod.facts.prefetchCallbacks(target, members);
    for (const member of members) {
      const type = mod.facts.propertyType(target, member.name);
      if (type) noteGetterReader(mod, node, fn, type, { expression, index, name: prop });
    }
  }
  const lost = erasedDataPath(mod, given, target, () => [expression], overwrittenKeys(mod, expression));
  if (lost === undefined) return;
  if (mod.diagnostics.some((d) => d.severity === 'error' && (
    d.start >= expression.pos && d.end <= expression.end ||
    parameter.getSourceFile().fileName === mod.file && d.start >= parameter.pos && d.end <= parameter.end
  ))) return;
  const callee = isCallLike(mod, node) ? functionName(mod, fn) ?? shortText(mod, node.expression) : '<' + shortText(mod, node.tagName) + '>';
  const where = prop ?? (parameter.name.kind === mod.kind.Identifier ? foreignText(mod, parameter.name) : 'props');
  const returned = lost.includes('()');
  let action = returned ? 'Read the needed fields in the callback and return those, or pass the data as a typed prop.' :
    'Use the generated type for the data, or pass only the fields needed.';
  // A rest parameter's items typed with the generated type are not followed either (TACTIQL1001): the list as one parameter is.
  const call = isCallLike(mod, node) && node.kind === mod.kind.CallExpression ? node as Ast.CallExpression : undefined;
  if (!returned && prop === undefined && parameter.dotDotDotToken && parameter.name.kind === mod.kind.Identifier && call && fn.getSourceFile() === mod.sourceFile) {
    const items = call.arguments.slice(last);
    if (items.length && !items.some((item) => item.kind === mod.kind.SpreadElement)) {
      const types = [...new Set(items.map((item) => mod.checker.typeToString(typeAt(mod, item))))];
      const list = `readonly ${types.length > 1 ? `(${types.join(' | ')})` : types[0]}[]`;
      const name = textOf(mod, parameter.name);
      const head = call.arguments.slice(0, last).map((argument) => textOf(mod, argument));
      action = `Take the list as one parameter typed with the generated type, (${name}: ${list}) in place of (${textOf(mod, parameter)}), and pass a list where ` +
        `it is called: ${textOf(mod, call.expression)}(${[...head, `[${items.map((item) => textOf(mod, item)).join(', ')}]`].join(', ')}) in place of ${textOf(mod, call)}` +
        `${importNote(mod, types.join(' | '), mod.file)}.`;
    }
  }
  reportAt(mod, 'error', codes.typedAny, expression,
    `"${callee}" receives query data at "${where}${lost}" typed any. Reads there cannot be followed back to the query. ${action}`,
    { recipe: returned ? 'return-read-fields' : 'type-parameter' });
}

/**
 * Schema data handed to a function or component of the project, with a body, at a place the checker types any
 * (TACTIQL1160): a parameter written `any`, one with no type (implicit any), one whose type does not resolve (the error
 * type), or the member of its type a prop or property lands in (`props: { todo: any }`). A JSX element is a call of
 * its component: an attribute, a child or a property of a spread lands in its props (`prop`). Reported at the annotation
 * in this module (the parameter's name where it has none), else at what is passed with the annotation as related.
 * `carried`: the caller knows the expression holds schema data (a property of a spread, whose object is handed).
 */
export function anyParameter(mod: ModuleAnalysis, context: SinkContext, index: number, expression: Ast.Node, options: { prop?: string; carried?: boolean } = {}): boolean {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  const tagged = (context.node as Ast.Node).kind === k.TaggedTemplateExpression ? context.node as unknown as Ast.TaggedTemplateExpression : undefined;
  if (tagged && !context.fn) return false;
  let declaration = context.fn;
  if (!declaration) {
    const signature = signatureOf(mod, context.node);
    if (mod.checker.isUnknownSignature(signature) || !signature.declaration || isExternalPath(signature.declaration.path)) return false;
    if (signature.declaration.path === mod.host.generatedPath) return false;
    declaration = signature.declaration.resolve() as FnNode | undefined;
  }
  if (!declaration || !declaration.body || !declaration.parameters) return false;
  const parameter = declaration.parameters[index];
  if (!parameter || parameter.dotDotDotToken) return false;
  const { prop } = options;
  const own = typeAt(mod, parameter);
  const whole = !!(own.flags & TypeFlags.Any);
  // (The member of the parameter's type a prop lands in: `todo` of `props: { todo: any }`.)
  const memberType = !whole && prop !== undefined ? mod.facts.propertyType(withoutNullish(mod, own), prop) : undefined;
  const member = !!memberType && !!(memberType.flags & TypeFlags.Any);
  // (Or any below where an object or tuple handed holds the data: `pair: readonly [any, number]` given `[todo, at]`.)
  const held = withoutNullish(mod, typeAt(mod, expression));
  const below = !whole && !member && prop === undefined && !!parameter.type && holdsInMembers(mod, held) && anyStands(mod, own, held);
  if (!whole && !member && !below) return false;
  if (!below && !options.carried && !carriedAt(mod, expression).length) return false;
  const type = mod.checker.typeToString(typeAt(mod, expression));
  const callee = tagged ? shortText(mod, tagged.tag) : isCallLike(mod, context.node) ? shortText(mod, context.node.expression)
    : `<${shortText(mod, context.node.tagName)}>`;
  // The parameter may be another module's: its own text.
  const name = foreignText(mod, parameter.name);
  const note = importNote(mod, type, parameter.getSourceFile().fileName);
  const written = parameter.type;
  const among = prop === undefined ? `as ${type}${note}` : `with "${prop}: ${type}" among its properties${note}`;
  let annotation: Ast.Node = written ?? parameter.name;
  let typed = 'which is typed any';
  let fix = `Type "${name}" ${among}.`;
  let recipe: 'type-parameter' | 'annotate-parameter' | 'fix-type' = 'type-parameter';
  // The related location's label, when the annotation is in another module: what it is, then what to type it as.
  let label = `"${name}" typed any`;
  if (below) {
    mod.anyHandedAt.add(keyOf(expression));
    typed = `which is typed ${mod.checker.typeToString(own)}, where any stands for it or for data inside it`;
    label = `"${name}" typed ${foreignText(mod, written!)}`;
  } else if (member) {
    // Where the member is declared with its type (`todo: any` of a type literal or an interface), else the parameter's.
    const declared = mod.checker.getPropertyOfType(withoutNullish(mod, own), prop!)?.declarations[0]?.resolve();
    if (declared?.kind === k.PropertySignature && (declared as Ast.PropertySignatureDeclaration).type) annotation = (declared as Ast.PropertySignatureDeclaration).type!;
    typed = `whose "${prop}" is typed any`;
    fix = `Type "${prop}" there as ${type}${note}.`;
    label = `"${prop}" typed any`;
  } else if (!written) {
    typed = 'which has no type (implicit any)';
    fix = `Give "${name}" the type of what it is handed: ${prop === undefined ? `${type}${note}` : `a type with "${prop}: ${type}" among its properties${note}`}.`;
    recipe = 'annotate-parameter';
    label = `"${name}" with no type`;
  } else if (written.kind !== k.AnyKeyword) {
    // A type that does not resolve: an import its module does not export, a name declared nowhere.
    const text = foreignText(mod, written);
    typed = `which the checker types any (${text}: ${whyAnyType(mod, written)})`;
    fix = `Fix "${text}" (the import or the name), or type "${name}" ${among}.`;
    recipe = 'fix-type';
    label = `"${name}" typed ${text}, which the checker types any`;
  }
  const message = `"${shortText(mod, expression)}" is ${below ? 'or holds ' : ''}schema data (${type}) passed ${prop === undefined ? '' : `as "${prop}" `}to "${name}" of ${callee}, ` +
    `${typed}, so the fields ${callee} reads from it cannot be followed back to the query and are not fetched. ${fix}`;
  const source = annotation.getSourceFile();
  if (source.fileName === mod.file) {
    reportAt(mod, 'error', codes.typedAny, annotation, message, { recipe });
  } else {
    // Reported where the data is passed, with the annotation to change as the related location.
    reportAt(mod, 'error', codes.typedAny, expression, message, {
      recipe,
      related: [mod.host.locate(source.fileName, annotation.getStart(source), annotation.end, `${label}, which to type ${member || prop === undefined ? `as ${type}` : `with "${prop}: ${type}" among its properties`}`)],
    });
  }
  return true;
}

/** For `anyParameter`: why the checker types an annotation that is not `any` itself any (a message only). */
function whyAnyType(mod: ModuleAnalysis, node: Ast.Node): string {
  const k = mod.kind;
  if (node.kind !== k.TypeReference) return `"${foreignText(mod, node)}" is any`;
  let root = (node as Ast.TypeReferenceNode).typeName as Ast.Node;
  while (root.kind === k.QualifiedName) root = (root as Ast.QualifiedName).left;
  const text = foreignText(mod, (node as Ast.TypeReferenceNode).typeName);
  const declaration = symbolAt(mod, root)?.declarations[0]?.resolve();
  if (!declaration) return `"${text}" names no type`;
  if (declaration.kind === k.ImportSpecifier || declaration.kind === k.ImportClause || declaration.kind === k.NamespaceImport) return whyAny(mod, root);
  if (declaration.kind === k.TypeAliasDeclaration) return `"${text}" is declared as ${foreignText(mod, (declaration as Ast.TypeAliasDeclaration).type)}`;
  return `"${text}" is typed any`;
}

/** Casts that hide an object from a later read, even when it passes through an alias first. */
export function checkErasures(mod: ModuleAnalysis, casts: readonly Ast.Node[]): void {
  const { TypeFlags } = mod.host.backend.sync;
  for (const cast of casts) {
    const target = typeAt(mod, cast);
    const operand = (cast as Ast.AsExpression).expression;
    // Reading a stored unknown as any hides the field even when we can trace
    // the value back to a query. Calls are followed at their result in ensureConsumers.
    const erased = (target.flags & TypeFlags.Any) && looselyTyped(mod, typeAt(mod, operand)) &&
      skipOuter(mod, operand).kind !== mod.kind.CallExpression;
    if ((erased || primitiveType(mod, target)) && !primitiveType(mod, typeAt(mod, operand)) && resolve(mod, operand).targets.length) {
      reportAt(mod, 'error', codes.untraceable, cast,
        `A cast hides schema data in "${shortText(mod, operand)}" by typing it as ${mod.checker.typeToString(target)}. ` +
        'The value is still an object, so reads of its fields cannot be followed. Pass it with its generated type or read the field you need first.',
        { recipe: 'drop-the-cast' });
      continue;
    }
    const why = erasure(mod, cast);
    if (why && !carriedAt(mod, cast).length) untraceable(mod, cast, why);
  }
}

