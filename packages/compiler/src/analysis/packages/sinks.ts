/**
 * What the type of a place can read is selected on the data put there (`sink`): declared fields, an index, a value
 * serialized, a type computed from the data's.
 */
import type { FnNode, Input, ParamPath, Target, Value, Write } from '../analysis-types.ts';
import { EMPTY, WIDE_KEY } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { within } from '../analyze-functions.ts';
import { ITEM_CALLBACKS } from '../builtins.ts';
import { type Builtin, type Called } from '../generic-effects.ts';
import type { FragmentIR } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { companionPath } from '../../schema/companions.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isFunctionBoundary, isFunctionLiteral, isWrapper, literalKey, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, primitiveOnly, signatureOf, symbolAt, typeAt } from '../checker-access.ts';
import { usesOf } from '../argument-sites.ts';
import { classifyWrite, isAssignment } from '../bindings/assignments.ts';
import { lineOf, returnsOf } from '../resolution/lost-reads.ts';
import { computedNames } from '../places/passed-arguments.ts';
import { genericFlow } from './generic-calls.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { genericEffects } from './generic-summaries.ts';
import { placedData, structuredFlows } from './structured-data.ts';
import { isEmptyLiteral, resolve } from '../resolution/traced-values.ts';
import { typeHolds } from '../returns/summaries.ts';
import { calleeTarget } from '../returns/settled-bindings.ts';
import { libraryDeclarations, libraryType } from '../writes/opaque-calls.ts';
import { keyFromAround, onlyFunctionCalled } from './keyed-callbacks.ts';
import { selectField } from '../selections.ts';
import { listItemTypes } from './row-types.ts';
import { constraintOf, withoutNullish } from '../callbacks/expected-types.ts';
import { shortText } from '../provenance.ts';
import { isMock, madeHere, writtenOver } from '../resolution/written-objects.ts';
import { isLooseList, looseContainer, valuesMadeWith, withoutNull } from './filled-containers.ts';
import { isLoose, selectExpected } from './selected-types.ts';
import { isContainer } from '../bindings/container-puts.ts';
import { anyInside, anyQuietPlace, anyStands } from './any-places.ts';
import { isFeedType } from '../operations/mutation-calls.ts';
import { importedRegistry } from '../spreads/picked-values.ts';
import { untraceable } from '../resolution/untraced-reasons.ts';
import { mayHoldSchema } from '../callbacks/passed-through.ts';
import { libraryHolds } from '../positions/flow-positions.ts';
import { looselyReported } from '../resolution/loose-values.ts';
import { unseenFields, unseenNote } from './unnamed-fields.ts';
import { projectedFrom } from '../contexts/context-shapes.ts';
import { classComponentReading } from '../resolution/kept-data.ts';
import { slotTarget } from '../owners/owner-guards.ts';

/** Methods of a list that read it and leave it as it is: a list of keys used only so holds the keys the call wrote. */
const READ_ONLY_LIST_METHODS = new Set([...ITEM_CALLBACKS, 'includes', 'indexOf', 'lastIndexOf', 'join', 'slice', 'at', 'concat', 'entries', 'keys', 'values', 'toSorted', 'toReversed']);

/** Whether a node is a call, with no arguments, of a parameter of `fn` that it never assigns (`make()`). */
export function calledParameter(mod: ModuleAnalysis, node: Ast.Node, fn: FnNode): boolean {
  const call = skipOuter(mod, node);
  return call.kind === mod.kind.CallExpression && !(call as Ast.CallExpression).arguments.length &&
    unwrittenParameter(mod, fn, (call as Ast.CallExpression).expression) !== undefined;
}

/** The index of a parameter of `owner` that `node` names, when `owner` never assigns it: a key or a callback it is given. */
export function unwrittenParameter(mod: ModuleAnalysis, owner: FnNode, node: Ast.Node, rest = false): number | undefined {
  const name = skipOuter(mod, node);
  if (name.kind !== mod.kind.Identifier) return undefined;
  const declaration = declarationOf(mod, name);
  const index = owner.parameters.findIndex((parameter) => same(parameter, declaration));
  const parameter = owner.parameters[index];
  if (!parameter || (!rest && parameter.dotDotDotToken) || parameter.name.kind !== mod.kind.Identifier) return undefined;
  const writes: Write[] = [];
  for (const use of usesOf(mod, parameter.name as Ast.Identifier)) classifyWrite(mod, use, writes);
  return writes.length ? undefined : index;
}

/**
 * The names a key can be that a function the call passes returns (`readVia(todo, 'done', () => 'text')` for `item[other()]`):
 * what each of its returns can be by type. Undefined when the argument is no function written there or a return is no key.
 */
export function returnedKeyNames(mod: ModuleAnalysis, arg: Ast.Node | undefined): string[] | undefined {
  const fn = arg && skipOuter(mod, arg);
  if (!fn || !isFunctionLiteral(mod, fn)) return undefined;
  const returns = returnsOf(mod, fn);
  const names: string[] = [];
  for (const returned of returns) {
    const each = computedNames(mod, returned);
    if (!each) return undefined;
    names.push(...each);
  }
  return names.length ? [...new Set(names)] : undefined;
}

/**
 * What a call of a generic function of the project returns where its summary loses the data (`groupBy(todos, key)`
 * returning a `Record` it fills, `keyBy`): when its body confirms that each value it returns is an item it was given, a
 * list or a container of them that it made and put nothing else into (see `checkBody`), the result holds the items of
 * what the call passes there, and nothing else. Undefined when any use of the data in the body is not accounted for, or a
 * value it returns is not one of those.
 */
export function heldResult(mod: ModuleAnalysis, call: Ast.CallExpression, fn: FnNode): Value | undefined {
  if (!fn.body || call.arguments.some((arg) => arg.kind === mod.kind.SpreadElement)) return undefined;
  const transfers: Ast.Node[] = [];
  const targets: Target[] = [];
  for (const [index, arg] of call.arguments.entries()) {
    const flow = genericFlow(mod, fn, index);
    const flows: readonly { index: number; items: boolean; called?: Called }[] = flow ? carriedAt(mod, arg).length ? [flow] : [] : structuredFlows(mod, fn, index);
    for (const { items, called } of flows) {
      const effects = fn.getSourceFile().fileName === mod.file ? genericEffects(mod, fn, index, items, 0, called) : mod.host.genericEffectsFor(fn, index, items, 0, called);
      // (What a function this call does not pass would return, `mapper ? mapper(node) : node`, is never there.)
      if (!effects || effects.unresolved.some((each) => each.kind !== 'beside' || !leftOut(mod, call, fn, each.at))) return undefined;
      if (!effects.transfers.length) continue;
      transfers.push(...effects.transfers);
      const placed = called && placedData(mod, fn, index, arg, called.slice('inside.'.length));
      if (placed?.untraced && !madeHere(mod, arg)) return undefined;
      for (const target of called ? placed?.targets ?? [] : resolve(mod, arg).targets) if (!targets.includes(target)) targets.push(target);
      // Other parameters it puts beside the data: what this call passes there is in the result too.
      for (const source of effects.sources) {
        const other = call.arguments[source];
        if (!other) continue;
        const value = resolve(mod, other);
        if (!value.targets.length && (carriedAt(mod, other).length || typeHolds(mod, typeAt(mod, other)))) return undefined;
        for (const target of value.targets) if (!targets.includes(target)) targets.push(target);
      }
    }
  }
  if (!targets.length) return undefined;
  const returns = returnsOf(mod, fn);
  if (!returns.length || !returns.every((returned) => transfers.some((transfer) => same(skipOuter(mod, transfer), skipOuter(mod, returned))) ||
      primitiveOnly(mod, returned) || isEmptyLiteral(mod, skipOuter(mod, returned)))) return undefined;
  return { targets };
}

/** Whether `node` calls an optional parameter of `fn` that `call` gives nothing (`mapper(node)` of `extractNodes(connection)`). */
function leftOut(mod: ModuleAnalysis, call: Ast.CallExpression, fn: FnNode, node: Ast.Node): boolean {
  const called = skipOuter(mod, node);
  const index = called.kind === mod.kind.CallExpression ? unwrittenParameter(mod, fn, (called as Ast.CallExpression).expression) : undefined;
  return index !== undefined && !call.arguments[index] && !fn.parameters[index]!.initializer;
}

/**
 * The built-in a call runs, on evidence from the standard library's declarations: a method by its name with its
 * receiver (`items.map`), a function by its name (`String`, `Array.from`, `new Map`). Undefined for any other call.
 */
export function builtinCalled(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression): Builtin | undefined {
  const target = calleeTarget(mod, call.expression);
  if (!target?.symbol || !libraryDeclarations(mod, target.symbol.declarations)) return undefined;
  if (!target.receiver) return { name: target.text };
  const owner = target.receiver.kind === mod.kind.Identifier ? (target.receiver as Ast.Identifier).text : undefined;
  const global = owner && symbolAt(mod, target.receiver);
  if (owner && global && libraryDeclarations(mod, global.declarations) && /^[A-Z]/.test(owner)) return { name: `${owner}.${target.text}` };
  return { name: target.text, receiver: target.receiver };
}

/**
 * A helper reading a parameter by key (`cell<T, K extends keyof T>(row: T, key: K)`):
 * select its scalar fields at the call where the keys are known. Check every use before
 * replacing the normal structural sink, including when the row or key is handed on.
 */
export function selectIndexedParameter(mod: ModuleAnalysis, input: Input, call: Ast.CallExpression, fn: FnNode): boolean {
  const k = mod.kind;
  const parameter = fn.parameters[input.index];
  if (parameter?.name.kind !== k.Identifier || parameter.dotDotDotToken) return false;
  const uses = usesOf(mod, parameter.name as Ast.Identifier);
  const accesses = uses.map((use) => {
    let receiver = use;
    while (receiver.parent && isWrapper(mod, receiver.parent)) receiver = receiver.parent;
    const member = receiver.parent;
    if (member?.kind !== k.ElementAccessExpression && member?.kind !== k.PropertyAccessExpression) return undefined;
    const access = member as Ast.ElementAccessExpression | Ast.PropertyAccessExpression;
    return same(access.expression, receiver) ? access : undefined;
  });
  if (!accesses.some((access) => access?.kind === k.ElementAccessExpression)) {
    // A helper with a keyof parameter can also forward or alias the row before indexing it.
    // Its declared key identifies the data, but cannot prove what a second helper does with it.
    const { TypeFlags } = mod.host.backend.sync;
    const row = typeAt(mod, parameter);
    if (!accesses.includes(undefined) || !(row.flags & TypeFlags.TypeParameter) || !fn.parameters.some((other) => {
      const type = typeAt(mod, other);
      const key = type.flags & TypeFlags.TypeParameter ? mod.checker.getConstraintOfTypeParameter(type as Sync.TypeParameter) : type;
      return key && key.flags & TypeFlags.Index && (key as Sync.IndexType).getTarget().id === row.id;
    })) return false;
  }
  const targets = resolve(mod, input.expression).targets;
  if (!targets.length) return false;
  const typenames = mod.facts.direct(typeAt(mod, input.expression));
  const names = new Set<string>();
  // A key that can name many fields (TACTIQL1343): said at the call, beside what is selected, which does not change.
  let wide: { key: Ast.Node; fields: readonly string[] } | undefined;
  for (const access of accesses) {
    if (!access) {
      reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
        `"${textOf(mod, call.expression)}" takes a field key and uses the whole object where the compiler cannot follow its indexed reads. Read the field directly in the helper, or pass an object with the fields it needs.`,
        { recipe: 'type-with-fields' });
      return true;
    }
    if (access.kind === k.PropertyAccessExpression) {
      names.add((access as Ast.PropertyAccessExpression).name.text);
      continue;
    }
    const key = (access as Ast.ElementAccessExpression).argumentExpression;
    let fields = computedNames(mod, key);
    if (!fields && skipOuter(mod, key).kind === k.Identifier) {
      const binding = declarationOf(mod, skipOuter(mod, key));
      const index = fn.parameters.findIndex((other) => same(other, binding));
      const slot = fn.parameters[index];
      if (slot?.name.kind === k.Identifier && !slot.dotDotDotToken && !slot.initializer && !call.arguments.some((arg) => arg.kind === k.SpreadElement)) {
        const writes: Write[] = [];
        for (const use of usesOf(mod, slot.name as Ast.Identifier)) classifyWrite(mod, use, writes);
        const arg = call.arguments[index];
        if (!writes.length && arg) fields = computedNames(mod, arg);
        if (arg && fields && literalKey(mod, arg) === undefined && fields.filter((field) => field !== '__typename').length > WIDE_KEY) wide ??= { key: arg, fields };
      }
    }
    // `keys.map((key) => [key, row[key]])` with `keys` a parameter: each key of the list this call passes.
    if (!fields) fields = eachKeyOf(mod, key, fn, call)?.slice();
    // `prop(key)` returning `(x) => x[key]`: what the calls of the function around it pass for `key`.
    if (!fields) fields = keyFromAround(mod, key, fn)?.slice();
    // `item[other()]` with `other` a parameter: what the function this call passes for it returns.
    const inner = skipOuter(mod, key);
    if (!fields && inner.kind === k.CallExpression && !(inner as Ast.CallExpression).arguments.length && !call.arguments.some((arg) => arg.kind === k.SpreadElement)) {
      const index = unwrittenParameter(mod, fn, (inner as Ast.CallExpression).expression);
      if (index !== undefined) fields = returnedKeyNames(mod, call.arguments[index]);
    }
    if (!fields) {
      reportUnboundKey(mod, key, fn, textOf(mod, call.expression), input.expression);
      return true;
    }
    for (const field of fields) names.add(field);
  }
  for (const name of names) {
    if (name !== '__typename' && typenames.some((type) => {
      const field = mod.schema.field(type, name);
      return !field || field.args.length > 0 || mod.schema.compositeFieldType(field);
    })) {
      reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
        `"${textOf(mod, call.expression)}" reads "${name}" by key. Pass a scalar field that takes no arguments, or read the field and the data it needs before passing it.`,
        { recipe: 'type-with-fields' });
      return true;
    }
    selectField(mod, targets, typenames, name, input.expression);
  }
  if (wide) {
    const fields = wide.fields.filter((field) => field !== '__typename');
    const examples = mod.schema.keyExamples(typenames, fields);
    reportAt(mod, 'warning', codes.wideKey, call,
      `"${textOf(mod, call)}" can read ${fields.length} fields of ${typenames.join(' or ')} by "${textOf(mod, wide.key)}" (${fields.join(', ')}), so each is selected wherever ` +
      `this is read. Type the key as the names of the fields it reads (for example ${(examples.length ? examples
        : fields.filter((field) => typenames.every((type) => !mod.schema.field(type, field)?.args.length))).slice(0, 3).map((field) => `'${field}'`).join(' | ')}), or read each field by name.`,
      { recipe: 'narrow-key' });
  }
  return true;
}

/**
 * The keys a name stands for that a list of keys hands out one at a time: the item an item callback of the list takes
 * first (`keys.map((key) => row[key])`) or a `for...of` loop over it declares (`for (const key of keys) out[key] =
 * row[key]`), the list a parameter of `fn` it never assigns: each key the call gives there (see `listedKeys`).
 */
function eachKeyOf(mod: ModuleAnalysis, key: Ast.Node, fn: FnNode, call: Ast.CallExpression): readonly string[] | undefined {
  const each = keyItemOf(mod, key, fn);
  const index = each && !each.written ? unwrittenParameter(mod, fn, each.list, true) : undefined;
  return index === undefined ? undefined : listedKeys(mod, call, fn, index);
}

/**
 * The list a name in `fn` is each item of: the receiver of the item callback that takes it first (`keys.map((key) =>
 * ...)`), or what the `for...of` loop that declares it goes over; with the first place the name is assigned, if any.
 */
function keyItemOf(mod: ModuleAnalysis, key: Ast.Node, fn: FnNode): { list: Ast.Node; item: Ast.Identifier; written?: Ast.Node } | undefined {
  const k = mod.kind;
  const name = skipOuter(mod, key);
  if (name.kind !== k.Identifier) return undefined;
  const text = (name as Ast.Identifier).text;
  // (The nearest function or loop around it that declares that name, by the uses of its name.)
  for (let up: Ast.Node | undefined = name.parent; up && !same(up, fn); up = up.parent) {
    let declared: Ast.Node | undefined;
    let list: Ast.Node | undefined;
    if (up.kind === k.ArrowFunction || up.kind === k.FunctionExpression) {
      declared = (up as FnNode).parameters[0]?.name;
      const outer = up.parent;
      const builtin = outer?.kind === k.CallExpression && (outer as Ast.CallExpression).arguments[0] === up ? builtinCalled(mod, outer as Ast.CallExpression) : undefined;
      if (builtin?.receiver && ITEM_CALLBACKS.has(builtin.name)) list = builtin.receiver;
    } else if (up.kind === k.ForOfStatement) {
      const initializer = (up as Ast.ForOfStatement).initializer;
      declared = initializer.kind === k.VariableDeclarationList ? (initializer as Ast.VariableDeclarationList).declarations[0]?.name : undefined;
      list = (up as Ast.ForOfStatement).expression;
    } else continue;
    if (declared?.kind !== k.Identifier || (declared as Ast.Identifier).text !== text) continue;
    const uses = usesOf(mod, declared as Ast.Identifier);
    if (!list || !uses.some((use) => same(use, name))) return undefined;
    const writes: Write[] = [];
    const written = uses.find((use) => (classifyWrite(mod, use, writes), writes.length > 0));
    return { list, item: declared as Ast.Identifier, ...(written ? { written } : {}) };
  }
  return undefined;
}

/**
 * The keys a call gives a parameter that is a list of keys: each argument from there on, for a rest parameter
 * (`pick(xs, 'text', 'done')`), or the literal items of the list it passes (`pick(row, ['text', 'done'])`), or the
 * names its items' type can be. Undefined where the function may change the list (see `keyListChange`).
 */
export function listedKeys(mod: ModuleAnalysis, call: Ast.CallExpression, fn: FnNode, index: number): readonly string[] | undefined {
  const { TypeFlags } = mod.host.backend.sync;
  if (keyListChange(mod, fn, index)) return undefined;
  const literals = (type: Sync.Type): string[] | undefined => {
    const names: string[] = [];
    for (const member of type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]) {
      if (member.flags & TypeFlags.StringLiteral) names.push((member as Sync.StringLiteralType).value);
      else if (member.flags & TypeFlags.NumberLiteral) names.push(String((member as Sync.NumberLiteralType).value));
      else return undefined;
    }
    return names;
  };
  if (fn.parameters[index]?.dotDotDotToken) {
    const names: string[] = [];
    for (const given of call.arguments.slice(index)) {
      const each = given.kind === mod.kind.SpreadElement ? undefined : computedNames(mod, given);
      if (!each) return undefined;
      names.push(...each);
    }
    return names;
  }
  const given = call.arguments[index];
  if (!given || given.kind === mod.kind.SpreadElement) return undefined;
  const literal = skipOuter(mod, given);
  if (literal.kind === mod.kind.ArrayLiteralExpression) {
    const names: string[] = [];
    for (const element of (literal as Ast.ArrayLiteralExpression).elements) {
      const each = element.kind === mod.kind.SpreadElement ? undefined : computedNames(mod, element);
      if (!each) return undefined;
      names.push(...each);
    }
    return names;
  }
  const items = listItemTypes(mod, withoutNullish(mod, typeAt(mod, skipOuter(mod, given))));
  return items.length === 1 ? literals(items[0]!) : undefined;
}

/**
 * The first use of the list of keys `fn` takes at parameter `index` that may change what it holds: anything but a
 * `for...of` loop over it, its length, a copy of it, or a built-in method that only reads it (`keys.map(...)`). A
 * list the body adds to (`keys.push(extra)`) or hands on holds other keys than the call wrote. Undefined where none may.
 */
function keyListChange(mod: ModuleAnalysis, fn: FnNode, index: number, depth = 0): Ast.Node | undefined {
  const k = mod.kind;
  const parameter = fn.parameters[index];
  if (parameter?.name.kind !== k.Identifier) return parameter;
  for (const use of usesOf(mod, parameter.name as Ast.Identifier)) {
    let at: Ast.Node = use;
    while (at.parent && isWrapper(mod, at.parent)) at = at.parent;
    const parent = at.parent;
    if (parent?.kind === k.ForOfStatement && (parent as Ast.ForOfStatement).expression === at) continue;
    if (parent?.kind === k.SpreadElement) continue;
    if (parent?.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).expression === at) {
      const name = (parent as Ast.PropertyAccessExpression).name.text;
      if (name === 'length') continue;
      const call = parent.parent;
      const builtin = call?.kind === k.CallExpression && (call as Ast.CallExpression).expression === parent ? builtinCalled(mod, call as Ast.CallExpression) : undefined;
      if (builtin?.name === name && READ_ONLY_LIST_METHODS.has(name)) continue;
      if (builtin) return call;
    }
    // Handed on to a function of the project that leaves it as it is (`pluck(xs, keys)`).
    if (parent?.kind === k.CallExpression && (parent as Ast.CallExpression).expression !== at && depth < 4) {
      const call = parent as Ast.CallExpression;
      const at2 = call.arguments.indexOf(at as Ast.Expression);
      const callee = call.arguments.slice(0, at2 + 1).every((arg) => arg.kind !== k.SpreadElement) ? onlyFunctionCalled(mod, call) : undefined;
      if (callee && callee.parameters[at2] && !callee.parameters[at2]!.dotDotDotToken && !keyListChange(mod, callee, at2, depth + 1)) continue;
      return call;
    }
    return parent && isAssignment(mod, parent) ? parent : at;
  }
  return undefined;
}

/**
 * Why a generic function's read by `key` is not followed, where `key` is each item of a list (see `keyItemOf`): the
 * item is assigned, the list is no list of keys the call gives, or the function may change it. Undefined for any other key.
 */
function unfollowedKeyItem(mod: ModuleAnalysis, key: Ast.Node, fn: FnNode): string | undefined {
  const each = within(key, fn) ? keyItemOf(mod, key, fn) : undefined;
  if (!each) return undefined;
  const where = (node: Ast.Node) => `"${shortText(mod, node)}", ${node.getSourceFile().fileName === mod.file ? `line ${lineOf(mod, node)}` : mod.host.position(node)}`;
  if (each.written) return `it assigns "${each.item.text}" another key (${where(each.written.parent ?? each.written)})`;
  const index = unwrittenParameter(mod, fn, each.list, true);
  if (index === undefined) return `"${each.item.text}" is each item of "${shortText(mod, each.list)}", which is no list of keys the call gives`;
  const changed = keyListChange(mod, fn, index);
  if (changed) return `the list of keys it is given may hold other keys than the call wrote by the time it is read (${where(changed)})`;
  return undefined;
}

/** TACTIQL1013 at the data a generic function reads by `key`, a key the compiler cannot tie to what the call gives. */
export function reportUnboundKey(mod: ModuleAnalysis, key: Ast.Node | undefined, fn: FnNode, callee: string, data: Ast.Node): void {
  const why = key && unfollowedKeyItem(mod, key, fn);
  reportAt(mod, 'error', codes.computedKey, data, why
    ? `Cannot tell which fields "${callee}" reads on "${textOf(mod, data)}": ${why}. Read it by each key of a list parameter the function leaves as the call ` +
      'wrote it (for (const key of keys) or keys.map((key) => ...)), or pass an object with the fields it needs.'
    : `Cannot tell which field "${callee}" reads on "${textOf(mod, data)}". Pass a literal field name or a union of field names, or pass an object with the fields it needs.`,
  { recipe: 'type-key' });
}

/** Whether an expression is written in the fixture given to the testing module's `mockClient()` or `defineFixture()`. */
function inFixture(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  if (!/\b(mockClient|defineFixture)\b/.test(mod.sourceFile.text)) return false;
  const k = mod.kind;
  const within = new Set<Ast.SyntaxKind>([k.PropertyAssignment, k.ShorthandPropertyAssignment, k.SpreadAssignment, k.ObjectLiteralExpression, k.ArrayLiteralExpression, k.SpreadElement,
    k.ConditionalExpression, k.ArrowFunction, k.ParenthesizedExpression, k.AsExpression, k.SatisfiesExpression]);
  let at = expression;
  while (at.parent && within.has(at.parent.kind)) at = at.parent;
  const call = at.parent?.kind === k.CallExpression ? at.parent as Ast.CallExpression : undefined;
  if (!call || !same(call.arguments[0], at)) return false;
  const symbol = calleeTarget(mod, call.expression)?.symbol;
  const path = companionPath(mod.host.generatedPath, 'testing');
  return !!symbol && (symbol.name === 'mockClient' || symbol.name === 'defineFixture') && symbol.declarations.some((declaration) => declaration.path === path);
}

/**
 * `expression` is handed to a place typed `expected` that the compiler cannot see
 * into. What that place can read must be selected: nothing when it is typed loosely
 * (`unknown`, a type parameter, `{}`), the properties of a structural type, and it
 * is an error when the type is schema data, since its reads are out of sight.
 * `unseen` undefined means the place is in sight: parts typed as schema data stay
 * traced where they are read, so they need nothing here. `after`: the names written after it, where it is spread.
 */
export function sink(mod: ModuleAnalysis, expression: Ast.Node, expected: Sync.Type, unseen: string | undefined, after?: ReadonlySet<string>): void {
  // The list `insert.into` names is rewritten to where the runtime finds it: not handed on.
  if (mod.notReads.has(keyOf(skipOuter(mod, expression)))) return;
  // What a test puts in a fixture (`mockClient({ query: { todos } })`, `defineFixture(...)`) is answered, not read.
  if (inFixture(mod, expression)) return;
  // `mockLive(feed, pages)` of @tactiql/runtime/testing reads nothing of the live query or live feed it sets.
  const call = expression.parent;
  if (call?.kind === mod.kind.CallExpression && same((call as Ast.CallExpression).arguments[0], expression) && isMock(mod, call as Ast.CallExpression, 'mockLive')) return;
  // (`object | null` is as loose as `object`.)
  const bare = withoutNull(mod, expected);
  const container = looseContainer(mod, bare);
  const { TypeFlags: Flags } = mod.host.backend.sync;
  const object = !!(constraintOf(mod, bare).flags & Flags.NonPrimitive);
  if (isLoose(mod, expected) || container || object) {
    // `JSON.stringify(todos)`, `Response.json(data)`: whatever the place reads, it reads
    // all of it. Remembered, to warn when nothing selects a field of it (see `checkSerialized`). `object` says as
    // little of what is read as `unknown` does, and so does a Map or Set of them (`Map<string, unknown>`).
    const { TypeFlags } = mod.host.backend.sync;
    const made = skipOuter(mod, expression);
    if (container && made.kind === mod.kind.NewExpression && isContainer(mod, made)) {
      // `holder.map = new Map([[todo.id, todo]])`: what it is made with is put in a place typed so.
      const slot = mod.facts.typeArguments(bare)[/Map$/.test(bare.getSymbol()?.name ?? '') ? 1 : 0]!;
      for (const value of valuesMadeWith(mod, made as Ast.NewExpression)) {
        mod.putLoosely.add(keyOf(value));
        sink(mod, value, slot, unseen);
      }
    } else if (unseen !== undefined && (container || object || constraintOf(mod, expected).flags & (TypeFlags.Any | TypeFlags.Unknown))) {
      serializedIn(mod, expression, 0);
    }
    return;
  }
  // A list of anything (`useEffect(..., [feed])`'s dependencies) reads only identities; a list of `any` in sight
  // (`const steps: readonly any[] = todo.steps`) is read untyped (TACTIQL1160).
  if (isLooseList(mod, expected)) {
    if (unseen === undefined && anyStands(mod, expected, typeAt(mod, expression)) && carriedAt(mod, expression).length && !anyQuietPlace(mod, expression)) anyInside(mod, expression);
    return;
  }
  if (carriedAt(mod, expression).length) {
    const value = resolve(mod, expression);
    if (!value.targets.length) {
      // A feed handed on in sight (`useMemo(() => ({ feed, filter }), [feed])`): what is read of its pages is
      // traced where it is read, through the value that holds it.
      if (unseen === undefined && (value.feed || isFeedType(mod, typeAt(mod, expression)))) return;
      // Made here, not fetched (column definitions typed `Column<Todo>[]`, a fixture): nothing to select.
      if (!value.why && madeHere(mod, expression)) return;
      const inner = skipOuter(mod, expression);
      const declaration = inner.kind === mod.kind.Identifier ? declarationOf(mod, inner) : undefined;
      if (!value.why && declaration && importedRegistry(mod, declaration)) {
        const callee = calleeTextOf(mod, expression);
        reportAt(mod, 'error', codes.callbackUnbound, expression,
          `"${textOf(mod, expression)}" is a list of another module handed to "${callee}": what the functions in its items read where ` +
          `"${callee}" calls them with schema data is not followed from here. Call the functions of its items here, where the data is ` +
          `(${textOf(mod, expression)}.map((item) => ...)), or write the list in this module.`, { recipe: 'call-items-here' });
        return;
      }
      untraceable(mod, expression, value.why);
      return;
    }
    selectExpected(mod, after ? writtenOver(mod, value.targets, expression, after) : value.targets, expected, expression, unseen, 0, typeAt(mod, expression));
    return;
  }
  if (!mayHoldSchema(mod, expression) && !libraryHolds(mod, expression)) return;
  const value = resolve(mod, expression);
  sinkValue(mod, value, expected, expression, unseen);
}

/** Schema data in a value handed whole to a place typed `any` or `unknown`, with where it reads from. */
export function serializedIn(mod: ModuleAnalysis, expression: Ast.Node, depth: number): void {
  if (depth > 3 || (!carriedAt(mod, expression).length && !mayHoldSchema(mod, expression))) return;
  const value = resolve(mod, expression);
  if (value.targets.length) mod.serialized.push({ expression, targets: value.targets });
  for (const nodes of value.members?.values() ?? []) for (const node of nodes) serializedIn(mod, node, depth + 1);
}

/**
 * Data handed whole to `JSON.stringify`, `Response.json`, `postMessage` and the like
 * reads no field: what it holds is what other code happens to read. Warned about when
 * this module selects nothing on it (no field, no fragment spread), so a debugging
 * `console.log(todo)` of data that is read elsewhere stays quiet.
 */
export function checkSerialized(mod: ModuleAnalysis): void {
  for (const { expression, targets, keyed } of mod.serialized) {
    if (mod.placeOptions.has(keyOf(skipOuter(mod, expression)))) continue;
    // (Put into a loose Map or Set, its key fields read for the key: `cache.set(todo.id, todo)` reads no more than `cache.set(todo)`.)
    const keys = mod.putLoosely.has(keyOf(expression));
    const empty = targets.every((target) => !target.set.spreads.size && !target.set.inline.size &&
      [...target.set.fields.keys()].every((field) => field === '__typename' || (keys && mod.host.identityOf(target.set.type).includes(field))));
    if (!empty && !keyed) continue;
    const call = callAround(mod, expression);
    // Put into a container typed loosely whose read of a field is an error already (`(byId.get(id) as { text: string }).text`,
    // TACTIQL1001): one cause, said there.
    const into = keys && call?.kind === mod.kind.CallExpression ? skipOuter(mod, call.expression) : undefined;
    if (into?.kind === mod.kind.PropertyAccessExpression && looselyReported(mod, shortText(mod, (into as Ast.PropertyAccessExpression).expression))) continue;
    // `Object.is(todo, last)` compares.
    if (call && textOf(mod, skipOuter(mod, call.expression)) === 'Object.is') {
      const is = mod.checker.getSymbolAtLocation((skipOuter(mod, call.expression) as Ast.PropertyAccessExpression).name);
      if (is && libraryType(mod, is)) continue;
    }
    // A type guard or assertion (`asserts x is User`) looks at the value, it does not copy it.
    const declaration = call && !mod.checker.isUnknownSignature(signatureOf(mod, call)) ? signatureOf(mod, call).declaration?.resolve() : undefined;
    if ((declaration as { type?: Ast.Node } | undefined)?.type?.kind === mod.kind.TypePredicate) continue;
    // An error already says this data is lost there (a cast of what comes back).
    const start = (call ?? expression).getStart(mod.sourceFile);
    if (mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= start && diagnostic.end >= (call ?? expression).end)) continue;
    // Or one about the value itself (a page's query root handed on, TACTIQL1062), or about a value holding it, handed whole
    // to a function that reads every field (`Response.json({ todo })`, TACTIQL1351).
    const own = expression.getStart(mod.sourceFile);
    if (mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' &&
      ((diagnostic.start >= own && diagnostic.end <= expression.end) || (diagnostic.code === codes.wholeRead && diagnostic.start <= own && diagnostic.end >= expression.end)))) continue;
    // A read by a key that can name several fields (`String(todo[column.key as keyof Todo])`) is TACTIQL1343's, there: its fix,
    // the key typed as the fields it reads, is this one's too (none of them then an object to serialize).
    if (mod.diagnostics.some((diagnostic) => diagnostic.code === codes.wideKey && diagnostic.start === own && diagnostic.end === expression.end)) continue;
    const name = textOf(mod, expression);
    // Which fields are meant the compiler cannot see: the fix holds `unseenFields`, not a field of the type.
    const field = unseenFields()[0]!;
    const list = mod.facts.isList(mod.checker.getNonNullableType(typeAt(mod, expression)));
    const operand = isPlainOperand(mod, expression) ? name : `(${name})`;
    // A Map or Set of them (`holder.map = new Map([[todo.id, todo]])`): made again of what is meant.
    const made = mod.checker.getNonNullableType(typeAt(mod, expression)).getSymbol()?.name;
    // Data that may be null (`startQuery().todo(...)`): the fields of it when it is there, as it is when not.
    const valueType = typeAt(mod, expression);
    const sync = mod.host.backend.sync;
    const nullable = isPlainOperand(mod, expression) && (valueType.flags & sync.TypeFlags.Union) !== 0 &&
      (valueType as Sync.UnionOrIntersectionType).getTypes().some((member) => !!(member.flags & (sync.TypeFlags.Null | sync.TypeFlags.Undefined)));
    const container = made === 'Map' ? `new Map([...${operand}].map(([key, item]) => [key, { ${field}: item.${field} }]))`
      : made === 'Set' ? `new Set([...${operand}].map((item) => ({ ${field}: item.${field} })))` : undefined;
    const fix = container ? (nullable ? `${operand} && ${container}` : container)
      : list ? `${operand}${nullable ? '?' : ''}.map((item) => ({ ${field}: item.${field} }))`
      : nullable ? `${operand} && { ${field}: ${operand}.${field} }` : `{ ${field}: ${operand}.${field} }`;
    // A definition's data has readers elsewhere, whose fields its one operation fetches too.
    const shared = targets.map((target) => mod.definitionConsumers.has(target.root as FragmentIR) ? mod.consumers.get(target.root as FragmentIR) : undefined).find(Boolean);
    const callee = calleeTextOf(mod, expression);
    // A value taken by a key that can name object fields (`const { [k]: value } = comment`, TACTIQL1343 at the binding):
    // the fix is that key typed as the fields it reads, so that the value is never an object.
    const binding = expression.kind === mod.kind.Identifier ? declarationOf(mod, expression) : undefined;
    const narrowed = binding?.kind === mod.kind.BindingElement ? mod.narrowedKeys.get(keyOf(binding)) : undefined;
    if (narrowed && !keyed) {
      reportAt(mod, 'warning', codes.serializedData, expression,
        `Nothing is read from "${name}", so only its key fields are fetched: code that serializes or copies it (${callee}) reads no field the compiler ` +
          `can see. "${name}" is taken by "${narrowed.key}", which can name object fields (TACTIQL1343, line ${narrowed.line}): type "${narrowed.key}" as the ` +
          `names of the fields it reads (for example ${narrowed.narrow}), so that "${name}" is never an object.`,
        { recipe: 'send-fields' });
      continue;
    }
    if (keyed) {
      reportAt(mod, 'error', codes.computedKey, expression,
        `"${name}" is passed where any key can be read, so the compiler cannot tell which fields to fetch. Pass an object with the fields it needs, such as ${fix}.${unseenNote(mod, fix)}`,
        { recipe: 'read-by-name' });
      continue;
    }
    const what = shared
      ? `Nothing here reads a field of "${name}", and code that serializes or copies it (${callee}) reads none the compiler can see: ` +
        `what is sent depends on what the other readers of the definition "${shared}" read (only its key fields when none reads one).`
      : `Nothing is read from "${name}", so only its key fields are fetched: code that serializes or copies it (${callee}) ` +
        'reads no field the compiler can see.';
    reportAt(mod, 'warning', codes.serializedData, expression, `${what} Send the fields you mean, ${fix}, or pass it where it is typed with the fields it needs.${unseenNote(mod, fix, 'you mean')}`,
      { recipe: 'send-fields' });
  }
}

/** The call an argument is passed to. */
export function callAround(mod: ModuleAnalysis, expression: Ast.Node): Ast.CallExpression | Ast.NewExpression | undefined {
  for (let node = expression.parent; node; node = node.parent) {
    if (node.kind === mod.kind.CallExpression || node.kind === mod.kind.NewExpression) return node as Ast.CallExpression;
    if (isFunctionBoundary(mod, node)) return undefined;
  }
  return undefined;
}

/** Whether `.x` can be written after an expression as it is: a name, a member, a call, a list written out, an expression in parentheses. */
export function isPlainOperand(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const k = mod.kind;
  return [k.Identifier, k.PropertyAccessExpression, k.ElementAccessExpression, k.CallExpression, k.ParenthesizedExpression,
    k.NonNullExpression, k.ThisKeyword, k.ArrayLiteralExpression].includes(expression.kind);
}

/** The callee of the call an argument is passed to, for messages. */
export function calleeTextOf(mod: ModuleAnalysis, expression: Ast.Node): string {
  const call = callAround(mod, expression);
  if (call) return textOf(mod, call.expression);
  // A prop: the component it is passed to.
  for (let node = expression.parent; node && !isFunctionBoundary(mod, node); node = node.parent) {
    if (node.kind === mod.kind.JsxAttributes) return `<${textOf(mod, (node.parent as Ast.JsxOpeningElement).tagName)}>`;
  }
  return 'a library';
}

/** `sink` for an already resolved value: schema data, an object literal or a props object. */
/**
 * Whether a type of some of a schema type's fields (`Omit<Todo, 'note'>`, or a list of them) has a member that is a whole
 * schema object or a list of them (`author: User`), whose reads that type does not say.
 */
export function projectionHoldsWhole(mod: ModuleAnalysis, expected: Sync.Type, depth = 0): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const type = withoutNullish(mod, constraintOf(mod, expected));
  if (depth > 2) return false;
  if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => projectionHoldsWhole(mod, member, depth + 1));
  if (mod.facts.isList(type)) return listItemTypes(mod, type).some((item) => projectionHoldsWhole(mod, item, depth + 1));
  if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection)) || mod.facts.direct(type).length) return false;
  const properties = mod.facts.mayHold(mod.checker.getPropertiesOfType(type));
  if (!properties.length || !projectedFrom(mod, properties)) return false;
  return mod.facts.typesOfSymbols(properties).some((member) => {
    const held = withoutNullish(mod, member!);
    const items = mod.facts.isList(held) ? listItemTypes(mod, held) : [held];
    return items.some((item) => mod.facts.direct(withoutNullish(mod, item)).length === 1);
  });
}

/** Such data where an object or a list written in the call holds it (`useReactTable({ data: [todo] })`): the first of it. */
export function untracedProjectionIn(mod: ModuleAnalysis, expression: Ast.Node, depth: number): Ast.Node | undefined {
  const k = mod.kind;
  const plain = skipOuter(mod, expression);
  if (depth < 4 && plain.kind === k.ObjectLiteralExpression) {
    for (const property of (plain as Ast.ObjectLiteralExpression).properties) {
      const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined;
      const found = value && untracedProjectionIn(mod, value, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  if (depth < 4 && plain.kind === k.ArrayLiteralExpression) {
    for (const element of (plain as Ast.ArrayLiteralExpression).elements) {
      const found = untracedProjectionIn(mod, element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  return untracedProjection(mod, plain) ? plain : undefined;
}

/**
 * Whether an expression is data typed with some of a schema type's fields holding a whole schema object, from a class
 * component's this.props, which the compiler does not trace. (A function component's prop that has no fragment is said
 * where the data is passed to it, TACTIQL1007: see `projectionBlocked`.)
 */
export function untracedProjection(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  if (!classComponentReading(mod, expression) || !projectionHoldsWhole(mod, typeAt(mod, expression))) return false;
  const value = resolve(mod, expression);
  return !value.targets.length && !value.why && !value.param && !value.members && !value.lazy && !value.computed && !value.page && !madeHere(mod, expression);
}

export function sinkValue(mod: ModuleAnalysis, value: Value, expected: Sync.Type, site: Ast.Node, unseen: string | undefined, depth = 0): void {
  const { TypeFlags } = mod.host.backend.sync;
  if (isLoose(mod, expected)) return;
  if (value.targets.length) selectExpected(mod, value.targets, expected, site, unseen, depth);
  if (!value.members && !value.param && !value.lazy && !value.computed) {
    // An object that may hold schema data the compiler cannot trace (a helper's result it
    // cannot follow): what the place reads from it cannot be selected.
    if (value.why && !value.targets.length) untraceable(mod, site, value.why);
    // Data typed with some of a schema type's fields that comes from where the compiler cannot trace it (`this.props.todo`
    // of a class component typed `Omit<Todo, 'note'>`), handed where its reads are out of sight: what is read of a whole
    // schema object it holds (`author`) cannot be selected, as for the schema type itself (see `sink`).
    else if (!value.targets.length && unseen !== undefined && depth === 0 && !madeHere(mod, site) && projectionHoldsWhole(mod, expected)) untraceable(mod, site, undefined);
    return;
  }
  const type = withoutNullish(mod, constraintOf(mod, expected));
  if (type.flags & TypeFlags.Union) {
    // `{ kind: 'a'; t: { text: string } } | { kind: 'b' }`: whichever member the object is.
    const objects = { ...value, targets: EMPTY.targets };
    for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) sinkValue(mod, objects, member, site, unseen, depth);
    return;
  }
  if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection))) return;
  const properties = mod.checker.getPropertiesOfType(type);
  const passed = value.param && !value.members ? properties
    : properties.filter(({ name }) => value.members?.has(name) || value.lazy?.has(name));
  mod.facts.prefetchPropertyTypes(passed, type);
  for (const property of passed) {
    const nodes = value.members?.get(property.name);
    const propertyType = mod.facts.propertyType(type, property.name);
    if (!propertyType) continue;
    if (nodes) {
      for (const member of nodes) sink(mod, member, propertyType, unseen);
      continue;
    }
    const lazy = value.lazy?.get(property.name);
    if (lazy) {
      const member = lazy();
      if (member.why && !member.targets.length) untraceable(mod, site, member.why);
      else sinkValue(mod, member, propertyType, site, unseen, depth + 1);
      continue;
    }
    if (value.param && !value.members) {
      const path: ParamPath = { ...value.param, path: [...value.param.path, property.name] };
      const slot = slotTarget(mod, path);
      if (slot.length) selectExpected(mod, slot, propertyType, site, unseen, depth + 1);
    }
  }
  // Members only an index signature types (`Record<string, { text: string }>`,
  // `Record<number, ...>`, `{ [key: \`item-${number}\`]: ... }`).
  // Members of an object a call returned (`lazy`) count as much as those written inline.
  const named = new Set(properties.map((property) => property.name));
  const unnamed = [...(value.members?.keys() ?? []), ...(value.lazy?.keys() ?? [])].filter((name) => !named.has(name));
  const infos = unnamed.length ? mod.checker.getIndexInfosOfType(type) : [];
  for (const name of infos.length ? unnamed : []) {
    for (const info of indexInfosFor(mod, infos, name)) {
      const nodes = value.members?.get(name);
      if (nodes) {
        for (const member of nodes) sink(mod, member, info.valueType, unseen);
        continue;
      }
      const member = value.lazy!.get(name)!();
      if (member.why && !member.targets.length) untraceable(mod, site, member.why);
      else sinkValue(mod, member, info.valueType, site, unseen, depth + 1);
    }
  }
  // `{ [key]: todo }`: each property and index signature the key may name.
  for (const { key, get } of value.computed ?? []) {
    const keyType = key && typeAt(mod, key);
    const places = [
      ...properties.filter((property) => keyMayName(mod, keyType, property.name)).map((property) => mod.facts.propertyType(type, property.name)),
      ...mod.checker.getIndexInfosOfType(type).filter((info) => keyMayIndex(mod, keyType, info.keyType)).map((info) => info.valueType),
    ];
    if (!places.length) continue;
    const member = get();
    if (member.why && !member.targets.length) untraceable(mod, site, member.why);
    else for (const place of places) if (place) sinkValue(mod, member, place, site, unseen, depth + 1);
  }
}

/** Whether a computed key of this type (undefined: a key out of sight) may be the property `name`. */
function keyMayName(mod: ModuleAnalysis, keyType: Sync.Type | undefined, name: string): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  if (!keyType || keyType.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
  const numeric = name !== '' && String(Number(name)) === name;
  return mod.checker.isTypeAssignableTo(mod.checker.getStringLiteralType(name), keyType) ||
    (numeric && mod.checker.isTypeAssignableTo(mod.checker.getNumberLiteralType(Number(name)), keyType));
}

/** Whether a computed key of this type may be covered by an index signature keyed by `indexType`. */
function keyMayIndex(mod: ModuleAnalysis, keyType: Sync.Type | undefined, indexType: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  if (!keyType || keyType.flags & (TypeFlags.Any | TypeFlags.Unknown) || indexType.flags & TypeFlags.String) return true;
  return mod.checker.isTypeAssignableTo(keyType, indexType) || mod.checker.isTypeAssignableTo(indexType, keyType);
}

/** The index signatures a property name is typed by: string ones, number ones for numeric names, matching patterns. */
function indexInfosFor(mod: ModuleAnalysis, infos: readonly Sync.IndexInfo[], name: string): Sync.IndexInfo[] {
  const { TypeFlags } = mod.host.backend.sync;
  const numeric = name !== '' && String(Number(name)) === name;
  return infos.filter((info) => {
    const key = info.keyType;
    if (key.flags & TypeFlags.String) return true;
    if (key.flags & TypeFlags.Number) return numeric;
    const literal = numeric
      ? [mod.checker.getStringLiteralType(name), mod.checker.getNumberLiteralType(Number(name))]
      : [mod.checker.getStringLiteralType(name)];
    return literal.some((candidate) => mod.checker.isTypeAssignableTo(candidate, key));
  });
}

