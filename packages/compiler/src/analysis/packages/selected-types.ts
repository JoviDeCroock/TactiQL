/**
 * The fields a declared type names, selected on the data that flows to it, and data written into properties, patterns
 * and defaults.
 */
import type { Entry, Slot } from '../analysis-results.ts';
import type { FnNode, Target } from '../analysis-types.ts';
import { readableWithout } from '../analyze-functions.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import type { SelectionSet } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { constraintOf, withoutNullish } from '../callbacks/expected-types.ts';
import { functionsCalled } from '../callbacks/function-values.ts';
import { calleeMember, isFnNode, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { anyInside, anyQuietPlace, anyStands, dataArguments } from './any-places.ts';
import { listItemTypes } from './row-types.ts';
import { keptIn } from '../positions/handed-on.ts';
import { widenedTypes, type Widened } from '../positions/widened-types.ts';
import { sayLoose } from './loose-uses.ts';
import { pickHint, shortText } from '../provenance.ts';
import { TAKES_INSIDE, unseenRecipe } from '../callbacks/unseen-code.ts';
import { holdsObjects } from '../resolution/loose-values.ts';
import { declarationOf, signatureOf, symbolAt, typeAt } from '../checker-access.ts';
import { selectField } from '../selections.ts';
import { projectedFrom } from '../contexts/context-shapes.ts';
import { argumentsInTypeMessage, mayHoldSchema, reportPassedPick } from '../callbacks/passed-through.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { isContainer, skipOuterUp } from '../bindings/container-puts.ts';
import { heldRef } from '../bindings/held-state.ts';
import { sink } from './sinks.ts';
import { isExternalCall } from '../spreads/actions.ts';
import { foreignText } from '../places/storage.ts';
import { isGlobalObject } from '../spreads/held-values.ts';
import { looselyTyped } from './loose-places.ts';
import { putInLoose } from './loose-containers.ts';
import { chainStart, ofReducer } from './filled-containers.ts';
import { addSpread, objectProperties } from '../spreads/returned-items.ts';
import { copyHint, resolve } from '../resolution/traced-values.ts';
import { isListValue } from '../resolution/member-types.ts';
import { entryOf } from '../owners/entries.ts';
import { functionName, nameOfProperty } from '../module-syntax.ts';
import { untraceable } from '../resolution/untraced-reasons.ts';
import { lineOf } from '../resolution/lost-reads.ts';

export function isLoose(mod: ModuleAnalysis, expected: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const type = constraintOf(mod, expected);
  if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Never | TypeFlags.NonPrimitive | TypeFlags.TypeParameter)) return true;
  if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return false;
  return !(type.flags & TypeFlags.Object);
}

/** Whether a value of the type may be `undefined`. */
export function allowsUndefined(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  return (type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]).some((each) => each.flags & TypeFlags.Undefined);
}

/**
 * Selects on schema data what a structural type can read: each of its properties
 * that is a field of the data, recursing into object-typed properties with the
 * field's selections (through lists and nullability). A list's targets are those
 * of its items, so arrays in the expected type are looked through. `given` is the type of the data itself where it is
 * handed on, when `site` is that data: a member of a union it was narrowed to is the only one read there.
 */
export function selectExpected(mod: ModuleAnalysis, targets: readonly Target[], expected: Sync.Type, site: Ast.Node, unseen: string | undefined, depth: number, given?: Sync.Type): void {
  if (!targets.length) return;
  // The place's own type is not all that is read of the data there: see `widenedTypes`.
  const around = functionAround(mod, site);
  const handed = mod.handingTo.length > 0;
  mod.widening = widenedTypes(mod, expected, { fns: handed ? mod.handingTo : around ? [around] : [], around, kept: handed ? undefined : keptIn(mod, site), at: handed ? mod.handingAt : undefined });
  mod.nesting = new Set();
  try {
    selectInto(mod, targets, expected, site, unseen, depth, 0, [], given);
  } finally {
    mod.widening = undefined;
    mod.nesting = undefined;
  }
}

/** What functions read of the data where they let it out of its type (`(account as any).isPrivate`): selected, or said where it cannot be followed. */
function sayLetOut(mod: ModuleAnalysis, { out, handed }: Widened, id: number, targets: readonly Target[], type: Sync.Type, site: Ast.Node, list: boolean): void {
  const found = out.get(id) ?? [];
  if (!found.length) return;
  const typenames = [...new Set(targets.map((target) => target.set.type))];
  // (An object that holds the data whole, `{ todo: Todo }`, names none of its fields: followed as the data, and said there.)
  if (!mod.checker.getPropertiesOfType(withoutNullish(mod, type)).some(({ name }) => typenames.some((typename) => mod.schema.field(typename, name)))) return;
  const typeText = mod.checker.typeToString(type);
  // The data itself is a read of its own (`f(query.todo)`): what is read of it is noted where it is handed on.
  const holder = skipOuterUp(mod, site.parent);
  const read = [mod.kind.CallExpression, mod.kind.NewExpression, mod.kind.VariableDeclaration, mod.kind.ReturnStatement, mod.kind.PropertyAssignment].includes(holder.kind) ? holder : undefined;
  // (What the call of the function itself gives for a key, `index(query.todo, 'text')`, is the field read, where no other call runs it.)
  const called = read?.kind === mod.kind.CallExpression ? (read as Ast.CallExpression) : undefined;
  const runs = called && found.some(({ effects }) => effects.reads.some((each) => each.path.some((step) => !('names' in step)))) ? functionsCalled(mod, called.expression).fns : [];
  for (const { fn, effects, grown } of found) {
    const name = functionName(mod, fn);
    const call = !handed.has(keyOf(fn)) && runs.some((run) => same(run, fn)) ? called : undefined;
    sayLoose(mod, effects, { expression: site, typenames, targets, name: name ? `"${name}"` : 'a function',
      lead: `"${shortText(mod, site)}" ${list ? 'holds' : 'is'} ${typenames.join(' | ')} data handed on typed ${typeText}`, list: false, fn, read, grown, ...(call ? { call } : {}) });
    // (Given back untyped, `(account: Known): any => account`: what its callers read of it is in no type.)
    if (effects.transfers.length) {
      reportAt(mod, 'error', codes.slotNotTraceable, site,
        `"${shortText(mod, site)}" ${list ? 'holds' : 'is'} ${typenames.join(' | ')} data handed on typed ${typeText}, and ${name ? `"${name}"` : 'a function'} gives it back without that type ` +
          `("${shortText(mod, effects.transfers[0]!)}", ${fn.getSourceFile().fileName === mod.file ? `line ${lineOf(mod, effects.transfers[0]!)}` : mod.host.position(effects.transfers[0]!)}), ` +
          `so what is read of it there is not fetched. ${grown ? `Give the list it is put in a type: ${grown}` : `Give what it returns the data's type (${typenames.join(' | ')}), or return the fields that are read`}.`,
        { recipe: grown ? 'type-the-list' : 'type-with-fields' });
    }
  }
}

/** The outermost function a node is in: data kept in a value of the function is handed on there. */
function functionAround(mod: ModuleAnalysis, node: Ast.Node): FnNode | undefined {
  let found: FnNode | undefined;
  for (let at: Ast.Node | undefined = node.parent; at; at = at.parent) if (isFnNode(mod, at)) found = at;
  return found;
}

function selectInto(mod: ModuleAnalysis, targets: readonly Target[], expected: Sync.Type, site: Ast.Node, unseen: string | undefined, depth: number, listDepth = 0,
  via: readonly string[] = [], given?: Sync.Type): void {
  const { TypeFlags } = mod.host.backend.sync;
  if (!mod.nesting) return;
  if (depth > 8) return nestsTooDeep(mod, site);
  // Not `getNonNullableType`: that turns a type parameter into `T & {}`.
  const type = constraintOf(mod, expected);
  // `any` below the type of the place (`Promise<any>`, `{ labels: any }`), also of a parameter of the project's: the data
  // there is read untyped (TACTIQL1160).
  if (depth > 0 && (unseen === undefined || unseen.includes(TAKES_INSIDE)) && type.flags & TypeFlags.Any && targets.length && !anyQuietPlace(mod, site)) {
    anyInside(mod, site);
    return;
  }
  if (isLoose(mod, type)) return;
  if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
    for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) selectInto(mod, targets, member, site, unseen, depth, listDepth, via, given);
    return;
  }
  const { widening } = mod;
  const narrowed = given && narrowedTo(mod, given);
  const memo = `${targets.map((target) => targetId(mod, target)).join(',')}:${type.id}:${narrowed?.id ?? ''}${unseen === undefined ? '' : ':unseen'}${widening ? `:${mod.widenings.get(widening) ?? mod.widenings.set(widening, mod.widenings.size).get(widening)}` : ''}`;
  if (mod.selectedExpected.has(memo)) return;
  mod.selectedExpected.add(memo);
  if (widening) sayLetOut(mod, widening, type.id, targets, type, site, listDepth > 0);
  for (const { type: wider, over } of widening?.types.get(type.id) ?? []) {
    const left = over.size ? targets.map((target) => ({ ...target, over: new Set([...target.over ?? [], ...over]) })) : targets;
    selectInto(mod, left, wider, site, unseen ?? `it is handed on there to a place typed ${mod.checker.typeToString(wider)}`, depth, listDepth, via, given);
  }

  // Lists select on their items: TypeScript only lets lists go where arrays are expected.
  if (mod.facts.isList(type)) {
    const items = narrowed && mod.facts.isList(narrowed) ? listItemTypes(mod, narrowed) : undefined;
    for (const element of listItemTypes(mod, type)) {
      selectInto(mod, targets, element, site, unseen, depth + 1, listDepth + 1, via, items?.length === 1 ? items[0] : undefined);
    }
    return;
  }
  const possible = [...new Set(targets.flatMap((target) => mod.schema.possibleTypes(target.set.type)))].sort();
  // `entry.__typename === 'Backfill' && <Row entry={entry} />`: the one type, not each the union can be.
  const only = narrowed && mod.facts.onlyObjects(narrowed) ? possible.filter((name) => mod.facts.direct(narrowed).includes(name)) : [];
  const typenames = only.length ? only : possible;
  const direct = mod.facts.direct(type);
  if (direct.length && unseen === undefined) return; // stays schema data, traced where it is read
  if (direct.length === 1 && via.length && !unseen!.endsWith('.') && !targets.some((target) => mod.schema.isAbstract(target.set.type))) {
    // A member of a type of some fields (`todo: Pick<Todo, 'text' | 'author'>`) that is the whole schema object: what is
    // read of it is what that type does not say. Not for a member of a union or interface (`result: SearchResult`): a
    // Pick of one of its types is no fix there.
    const member = [textOf(mod, site), ...via].join('.');
    reportAt(mod, 'error', codes.slotNotTraceable, site,
      `Cannot see what reads the ${direct[0]} data passed as "${textOf(mod, site)}": ${unseen}. "${member}" is the whole ${direct[0]} ` +
      `there: type it with only the fields read of it, like ${via.at(-1)}: ${pickHint(mod, direct[0])} with each field it reads in place of ` +
      '<field>, or pass the data to a component or function defined in this project.', { recipe: unseenRecipe(mod, unseen!) });
    return;
  }
  // Data of a union or interface (`result: SearchResult`): named as such, and typed by what is read of each type it can be,
  // or narrowed where it is passed; a Pick of one of its types is not its type.
  const abstract = direct.length ? targets.map((target) => target.set.type).find((name) => mod.schema.isAbstract(name)) : undefined;
  if (abstract) {
    const possible = mod.schema.possibleTypes(abstract);
    const picks = possible.slice(0, 3).map((name) => pickHint(mod, name)).join(' | ') + (possible.length > 3 ? ' | ...' : '');
    const recipe = unseenRecipe(mod, unseen!);
    reportAt(mod, 'error', codes.slotNotTraceable, site,
      `Cannot see what reads the ${abstract} data passed as "${textOf(mod, site)}": ${unseen}` +
      (unseen!.endsWith('.') ? '' : `. ${abstract} can be any of ${possible.join(', ')}: pass it to a component or function defined in this ` +
        `project, or type the parameter with the fields it reads of each, like ${picks} with each field it reads in place of <field>, ` +
        'or narrow it by __typename where it is passed ' +
        'and type the parameter with the fields it reads of that type.'),
      { recipe: recipe === 'type-with-fields' ? 'type-each-type' : recipe });
    return;
  }
  if (direct.length) {
    reportAt(mod, 'error', codes.slotNotTraceable, site,
      `Cannot see what reads the ${direct.join(' | ')} data passed as "${textOf(mod, site)}": ${unseen}` +
      // A reason that says what to do (a higher-order component) is the whole message.
      (unseen!.endsWith('.') ? '' : '. Pass it to a component or function defined in this project, or type the parameter with only the fields it reads, ' +
        `like ${pickHint(mod, direct[0])} (a callback prop: (value: ${pickHint(mod, direct[0])}) => void) with each field it reads in place ` +
        'of <field>, or pass the id.'),
      { recipe: unseenRecipe(mod, unseen!) });
    return;
  }
  // A container made of the data (`new Map(todos.map(...))`, `Object.fromEntries(...)`; see `boxedTargets`) typed by
  // where it is written (`Map<string, { text: string }>`, `Record<string, { text: string }>`): what it holds is read.
  const { ObjectFlags } = mod.host.backend.sync;
  if (type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
    const places = dataArguments(mod, type);
    for (const argument of mod.facts.typeArguments(type)) {
      // (`Iterable<T, any, any>`: an `any` that holds no data is no place of it.)
      if (argument.flags & TypeFlags.Any && !places.includes(argument)) continue;
      selectInto(mod, targets, argument, site, unseen, depth + 1, 0, via);
    }
  }
  // The type below itself, for data of the same types: it nests as deep as the data does. Said at once: three types that
  // each name the three have 3^8 paths down to the limit.
  const nested = `${typenames.join(',')}:${type.id}`;
  if (mod.nesting.has(nested)) return nestsTooDeep(mod, site);
  const properties = mod.checker.getPropertiesOfType(type);
  const indexes = mod.checker.getIndexInfosOfType(type);
  // A type that can consume any field. Direct indexed reads of a project helper were handled at its call.
  if (!properties.length && indexes.some((info) => !holdsObjects(mod, info.valueType, 0))) {
    // A record of rows (`Object.entries(byId)`) exposes its own keys. Only an
    // actual schema object can lose field reads here, including each item when
    // an array of schema objects is assigned to an array of unbounded records.
    let source: Sync.Type | undefined = typeAt(mod, site);
    for (let level = 0; level < listDepth && source; level++) {
      source = mod.checker.getIndexTypeOfType(withoutNullish(mod, source), mod.host.backend.sync.IndexKind.Number);
    }
    if (source && mod.facts.direct(source).length) mod.serialized.push({ expression: site, targets, keyed: true });
    // The items of a list read through index values typed `any` (`todo.steps as Partial<any>`): TACTIQL1160.
    else if (unseen === undefined && source && mod.facts.isList(withoutNullish(mod, source)) && indexes.some((info) => anyStands(mod, info.valueType)) &&
      !anyQuietPlace(mod, site)) anyInside(mod, site);
    return;
  }
  for (const info of indexes) selectInto(mod, targets, info.valueType, site, unseen, depth + 1, 0, via);
  if (!properties.length) return;
  const types = mod.facts.typesOfSymbols(properties);
  mod.nesting.add(nested);
  properties.forEach((property, index) => {
    if (!mod.nesting) return;
    const name = property.name;
    const definition = typenames.map((typename) => mod.schema.field(typename, name)).find(Boolean);
    if (!definition) {
      if (name === '__typename') selectField(mod, targets, typenames, name, site, undefined, property);
      else if (!mod.schema.isFieldName(name) && allowsUndefined(mod, types[index]!)) mod.ownFields.add(name);
      return;
    }
    if (definition.args.length && !readableWithout(definition) && !targets.every((target) => target.over?.has(name))) {
      // (Where TACTIQL1352 stands over it, a package's type that reads every field, `defaultValues: DeepPartial<T>`, the fix
      // is the fields handed as a plain object, said there; calling a field here is not one the user can make.)
      const start = site.getStart(mod.sourceFile);
      if (mod.diagnostics.some((diagnostic) => diagnostic.code === codes.libraryAny && diagnostic.start <= start && site.end <= diagnostic.end)) return;
      // A type of some of a schema type's fields (`Omit<User, 'id'>`) that includes it: said of the type the reader wrote.
      const projected = direct.length ? undefined : projectedFrom(mod, properties);
      if (projected) {
        reportPassedPick(mod, mod.handingTo, site, argumentsInTypeMessage(mod, site, type, name, projected, {}), type);
        return;
      }
      reportAt(mod, 'error', codes.structuralArguments, site,
        `"${textOf(mod, site)}" is passed where "${name}" is read as a plain property, but ${name} takes arguments. ` +
        `Call ${name}({ ... }) here and pass the result instead.`, { recipe: 'call-and-pass' });
      return;
    }
    const child = selectField(mod, targets, typenames, name, site, undefined, property);
    if (child.length) selectInto(mod, child, types[index]!, site, unseen, depth + 1, 0, [...via, name]);
  });
  mod.nesting?.delete(nested);
}

/** The type of data where it is handed on, without null: what its `__typename` was compared with narrowed it to. */
function narrowedTo(mod: ModuleAnalysis, given: Sync.Type): Sync.Type {
  return withoutNullish(mod, constraintOf(mod, given));
}

/** A place whose type nests without end, or deeper than is followed: reported, and nothing more is selected for it. */
function nestsTooDeep(mod: ModuleAnalysis, site: Ast.Node): void {
  mod.nesting = undefined;
  // (Under TACTIQL1352, a package's type that reads every field: its fix, the fields handed as a plain object, is the one.)
  const start = site.getStart(mod.sourceFile);
  if (mod.diagnostics.some((diagnostic) => diagnostic.code === codes.libraryAny && diagnostic.start <= start && site.end <= diagnostic.end)) return;
  reportAt(mod, 'error', codes.structuralDepth, site,
    `The type "${textOf(mod, site)}" is passed as nests deeper than the compiler follows (it may be recursive). ` +
    'Pass it to a function or component that takes the schema type itself (it gets a fragment), or use a type that stops nesting.');
}

function setId(mod: ModuleAnalysis, set: SelectionSet): number {
  let id = mod.setIds.get(set);
  if (id === undefined) mod.setIds.set(set, (id = mod.setIds.size));
  return id;
}

/** What is read of a target is its selection's, but for the fields a copy writes: two copies of one object are two. */
function targetId(mod: ModuleAnalysis, { set, over, written }: Target): string {
  const id = `${setId(mod, set)}`;
  if (!over && !written) return id;
  let copy = written && mod.writtenIds.get(written);
  if (written && copy === undefined) mod.writtenIds.set(written, (copy = mod.writtenIds.size));
  return `${id}[${copy ?? ''}|${[...over ?? []].sort().join('|')}]`;
}

/**
 * `holder.todo = todo`: reads of the property cannot be followed back to this
 * assignment (an object can be written anywhere), so it is a sink typed as the property.
 */
export function storeInProperty(mod: ModuleAnalysis, store: Ast.BinaryExpression): void {
  const pattern = skipOuter(mod, store.left);
  if (pattern.kind === mod.kind.ArrayLiteralExpression || pattern.kind === mod.kind.ObjectLiteralExpression) {
    storeInPattern(mod, pattern as Ast.ArrayLiteralExpression | Ast.ObjectLiteralExpression, store.right);
    return;
  }
  const carried = carriedAt(mod, store.right);
  if (!carried.length && !mayHoldSchema(mod, store.right)) return;
  const target = skipOuter(mod, store.left);
  // `byId[todo.id] = todo`, `rows[0] = todo` of a record or a list of unknown (a member of that type of its own is looked for by its name).
  if ((target.kind === mod.kind.ElementAccessExpression || (target.kind === mod.kind.PropertyAccessExpression && !symbolAt(mod, (target as Ast.PropertyAccessExpression).name))) &&
    looselyTyped(mod, typeAt(mod, target))) putInLoose(mod, store.right, (target as Ast.PropertyAccessExpression).expression);
  // `list[i] = todo` into a list the code makes here: what reads the list is followed to it (see withFills),
  // or into the accumulator of a `reduce` that starts from one (`acc[todo.id] = todo`).
  if (target.kind === mod.kind.ElementAccessExpression) {
    const declaration = declarationOf(mod, skipOuter(mod, (target as Ast.ElementAccessExpression).expression));
    if (declaration?.kind === mod.kind.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer &&
        declaration.getSourceFile().fileName === mod.sourceFile.fileName && isContainer(mod, (declaration as Ast.VariableDeclaration).initializer!)) return;
    if (declaration?.kind === mod.kind.Parameter && isReduceAccumulator(mod, declaration as Ast.ParameterDeclaration)) return;
  }
  // `ref.current = todo` of a ref the compiler follows (see `heldRef`): what is read through the ref is selected where it is read.
  if (target.kind === mod.kind.PropertyAccessExpression && (target as Ast.PropertyAccessExpression).name.text === 'current') {
    const ref = declarationOf(mod, skipOuter(mod, (target as Ast.PropertyAccessExpression).expression));
    if (ref?.kind === mod.kind.VariableDeclaration && heldRef(mod, ref as Ast.VariableDeclaration)) return;
  }
  const expected = typeAt(mod, target);
  const where = `"${textOf(mod, target)}" is a property, and reads of a property cannot be followed back to what is assigned to it`;
  if (carried.length && mod.facts.carried(expected).length) {
    reportAt(mod, 'error', codes.slotNotTraceable, store.right,
      `Cannot see what reads the ${carried.join(' | ')} data assigned here: ${where}. ${storageHint()}`, { recipe: 'keep-the-id' });
    return;
  }
  sink(mod, store.right, expected, where);
}

/**
 * `[rows[0], holder.picked] = [first, second]`, `({ todo: holder.picked } = found)`: each member it sets, as one set by
 * itself is. Items of one list put in another order (`[rows[i], rows[j]] = [rows[j], rows[i]]`) stay its own.
 */
function storeInPattern(mod: ModuleAnalysis, pattern: Ast.ArrayLiteralExpression | Ast.ObjectLiteralExpression, source: Ast.Node): void {
  const k = mod.kind;
  const given = skipOuter(mod, source);
  const parts = pattern.kind === k.ArrayLiteralExpression
    ? (pattern as Ast.ArrayLiteralExpression).elements.map((target, index) => ({ target: target as Ast.Node, value: given.kind === k.ArrayLiteralExpression ? (given as Ast.ArrayLiteralExpression).elements[index] : undefined }))
    : (pattern as Ast.ObjectLiteralExpression).properties.flatMap((property) => (property.kind === k.PropertyAssignment ? [{ target: (property as Ast.PropertyAssignment).initializer as Ast.Node, value: undefined }] : []));
  for (const { target, value } of parts) {
    let into = skipOuter(mod, target);
    if (into.kind === k.BinaryExpression) into = skipOuter(mod, (into as Ast.BinaryExpression).left);
    if (into.kind === k.ArrayLiteralExpression || into.kind === k.ObjectLiteralExpression) {
      storeInPattern(mod, into as Ast.ArrayLiteralExpression, value ?? source);
      continue;
    }
    if (into.kind !== k.ElementAccessExpression && into.kind !== k.PropertyAccessExpression) continue;
    const list = (node: Ast.Node) => textOf(mod, (skipOuter(mod, node) as Ast.ElementAccessExpression).expression);
    const from = value && skipOuter(mod, value);
    if (from?.kind === into.kind && into.kind === k.ElementAccessExpression && list(from) === list(into)) continue;
    const carried = carriedAt(mod, value ?? into);
    if (!carried.length) continue;
    reportAt(mod, 'error', codes.slotNotTraceable, value ?? source,
      `Cannot see what reads the ${carried.join(' | ')} data assigned here: "${textOf(mod, into)}" is set by a pattern, and reads of it cannot be followed back to what is assigned to it. ${storageHint()}`,
      { recipe: 'keep-the-id' });
  }
}

/** The function of lodash a call is of (`fill` of `_.fill(rows, todo)`), not of lodash/fp, whose functions write into nothing. */
export function lodashCall(mod: ModuleAnalysis, call: Ast.CallExpression): string | undefined {
  const from = isExternalCall(mod, call) ? signatureOf(mod, call).declaration : undefined;
  if (!from || !/[\\/]lodash[^\\/]*[\\/](?!fp)/.test(from.path)) return undefined;
  const name = (from.resolve() as { name?: Ast.Node } | undefined)?.name;
  // (A function held in a const, `fill: LoDashStatic['fill']` of @types/lodash-es: as the call names it.)
  return name ? foreignText(mod, name) : calleeMember(mod, call.expression)?.name ?? shortText(mod, call.expression);
}

/**
 * `Object.assign(holder, ...)`, also under another name (`const { assign } = Object`), and a library's call declared to
 * give back its first argument with the others merged into it (lodash's `assign`, `merge`, `defaults`: `TObject &
 * TSource`). lodash's write into it; another library's does where the result is thrown away, and may be a copy where it
 * is used (ramda's `mergeRight`), followed where that is read.
 */
export function mergesOnto(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  const k = mod.kind;
  if (call.arguments.length < 2) return false;
  const member = calleeMember(mod, call.expression);
  if ((member?.name === 'assign' || member?.name === 'defineProperties') && isGlobalObject(mod, member.receiver, 'Object')) return true;
  if ([k.ObjectLiteralExpression, k.ArrayLiteralExpression].includes(skipOuter(mod, call.arguments[0]!).kind)) return false;
  if (!lodashCall(mod, call) && !(skipOuterUp(mod, call.parent).kind === k.ExpressionStatement && isExternalCall(mod, call))) return false;
  const from = signatureOf(mod, call).declaration;
  if (!from) return false;
  const resolved = from.resolve();
  if (!resolved) return false;
  const declared = mod.facts.declaredSignature(resolved);
  const merged = mod.checker.getReturnTypeOfSignature(declared);
  if (!(merged.flags & mod.host.backend.sync.TypeFlags.Intersection)) return false;
  const parts = (merged as Sync.UnionOrIntersectionType).getTypes().map((part) => part.id);
  return [0, 1].every((at) => parts.includes(mod.facts.parameterType(declared, at).id));
}

/**
 * `Object.assign(holder, { picked: todo })` onto an object made before it, as `holder.picked = todo` is (see
 * `storeInProperty`); data handed whole (`Object.assign(holder, todo)`) is said where it is given. Onto an object made
 * there (`Object.assign({}, todo, { done: true })`), the result is the copy, and followed where it goes.
 */
export function assignOnto(mod: ModuleAnalysis, call: Ast.CallExpression): void {
  const k = mod.kind;
  const [target, ...sources] = call.arguments;
  if (!target || [k.ObjectLiteralExpression, k.ArrayLiteralExpression].includes(skipOuter(mod, target).kind)) return;
  // Onto a parameter (a draft, an argument of a helper): as onto a const. But a `useReducer`'s state is the walk's
  // (`changeFrom`), the accumulator of a `reduce` what its result holds, and data handed whole to it TACTIQL1351's.
  const root = chainStart(mod, target);
  let declared: Ast.Node | undefined = root.kind === k.Identifier ? declarationOf(mod, root) : undefined;
  while (declared?.kind === k.BindingElement) declared = declared.parent?.parent;
  const parameter = declared?.kind === k.Parameter ? declared as Ast.ParameterDeclaration : undefined;
  if (parameter && (ofReducer(mod, target) || isReduceAccumulator(mod, parameter))) return;
  const where = `"${textOf(mod, target)}" is an object made before this call, and reads of its properties cannot be followed back to what is assigned to them`;
  // `Object.defineProperties(holder, { picked: { value: todo } })`
  const described = calleeMember(mod, call.expression)?.name === 'defineProperties';
  for (const source of sources) {
    const literal = skipOuter(mod, source);
    const values = literal.kind === k.ObjectLiteralExpression
      ? (literal as Ast.ObjectLiteralExpression).properties.map((property) =>
        property.kind === k.PropertyAssignment ? described ? objectProperties(mod, (property as Ast.PropertyAssignment).initializer)?.get('value') : (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined)
      : [source];
    for (const value of values) {
      const carried = value ? carriedAt(mod, value) : [];
      if (!value || (!carried.length && !mayHoldSchema(mod, value))) continue;
      if (parameter && (value === source || value.parent.kind === k.SpreadAssignment) && mod.facts.direct(typeAt(mod, value)).length) continue;
      // Data handed whole (`Object.assign(draft, todo.details)`): its copy is followed, an object made in the call.
      const whole = value === source;
      reportAt(mod, 'error', codes.slotNotTraceable, value,
        `Cannot see what reads the ${carried.length ? carried.join(' | ') + ' ' : ''}data assigned here: ${where}. ` +
        (whole ? copyHint(mod, source) : storageHint()), { recipe: whole ? 'copy-into-new' : 'keep-the-id' });
    }
  }
}

/**
 * The accumulator of a `reduce` callback written inline, starting from a list, record or
 * collection made there (`todos.reduce((acc, todo) => { acc[todo.id] = todo; return acc; }, {})`):
 * nothing else holds it, so what the callback puts in is what the result holds.
 */
export function isReduceAccumulator(mod: ModuleAnalysis, parameter: Ast.ParameterDeclaration, part = false): boolean {
  const k = mod.kind;
  const fn = parameter.parent;
  if (!fn || !isFnNode(mod, fn) || !same(fn.parameters[0], parameter) || (parameter.name.kind !== k.Identifier && !part) || parameter.dotDotDotToken) return false;
  const call = skipOuterUp(mod, fn.parent);
  if (call?.kind !== k.CallExpression || !same(skipOuter(mod, (call as Ast.CallExpression).arguments[0]!), fn)) return false;
  const member = calleeMember(mod, (call as Ast.CallExpression).expression);
  const initial = (call as Ast.CallExpression).arguments[1];
  return !!member?.name?.startsWith('reduce') && !!initial && isListValue(mod, member.receiver) &&
    // (`part`: a list of the object it starts as, `acc.open` of `{ open: [], done: [] }`.)
    (isContainer(mod, initial) || (part && skipOuter(mod, initial).kind === k.ObjectLiteralExpression));
}

/** How to keep schema data across renders without storing it. */
export function storageHint(): string {
  return 'Keep the id instead (in state, a ref or a store) and look the object up in the current query data, ' +
    'e.g. todos.find((todo) => todo.id === selectedId), which the compiler can follow.';
}

/**
 * A default parameter value is what the function gets when a caller passes nothing,
 * so the parameter's fragment is spread on it like on any argument.
 */
export function spreadDefaults(mod: ModuleAnalysis, fn: FnNode): void {
  const k = mod.kind;
  const entry = entryOf(mod, fn);
  if (!entry) return;
  for (const slot of entry.slots) {
    const parameter = fn.parameters[slot.index];
    if (!parameter) continue;
    let fallback: Ast.Node | undefined;
    if (!slot.path.length) fallback = parameter.initializer;
    else if (slot.path.length === 1) {
      fallback = parameter.initializer && objectProperties(mod, parameter.initializer)?.get(slot.path[0]!);
      if (parameter.name.kind === k.ObjectBindingPattern) {
        const element = (parameter.name as Ast.ObjectBindingPattern).elements.find(
          (candidate) => nameOfProperty(mod, candidate.propertyName ?? candidate.name) === slot.path[0],
        );
        if (element?.initializer) spreadDefault(mod, element.initializer, slot, entry);
      }
    }
    if (fallback) spreadDefault(mod, fallback, slot, entry);
  }
}

function spreadDefault(mod: ModuleAnalysis, fallback: Ast.Node, slot: Slot, entry: Entry): void {
  if (!carriedAt(mod, fallback).length) return;
  const value = resolve(mod, fallback);
  if (!value.targets.length) untraceable(mod, fallback, value.why);
  else addSpread(mod, value.targets, slot, entry, fallback, undefined);
}

