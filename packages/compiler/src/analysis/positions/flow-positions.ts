/**
 * Every place a value is handed on to that may have a type of its own (`isFlowPosition`), and the fields that type
 * reads (`sinkFlows`).
 */
import type { CallLike } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { pluralOf } from '../../shared/nouns.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isExternalCallLike } from '../owners/callbacks-given.ts';
import { prefetchTypes, signatureOf, symbolAt, symbolReferences, typeAt } from '../checker-access.ts';
import { constraintOf, withoutNullish } from '../callbacks/expected-types.ts';
import { isLoose } from '../packages/selected-types.ts';
import { isAssignment } from '../bindings/assignments.ts';
import { carriedAt, helperCalls } from '../owners/parameter-types.ts';
import { mayHoldSchema } from '../callbacks/passed-through.ts';
import { typeHolds } from '../returns/summaries.ts';
import { anyByName, anyIndexed, anyInside, anyStands } from '../packages/any-places.ts';
import { sink } from '../packages/sinks.ts';
import { primitiveType } from '../module/captures.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { calleeMember, isFunctionBoundary, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { heldTypenames } from '../resolution/loose-values.ts';
import { dataContext, providerNamed } from '../contexts/context-shapes.ts';
import { isGlobalObject } from '../spreads/held-values.ts';
import { wholeReaderOf } from '../callbacks/whole-readers.ts';
import { shortText } from '../provenance.ts';
import { importNote } from '../spreads/handed-functions.ts';
import { argumentsUse } from './inferred-any.ts';
import { unionMembers } from '../packages/row-types.ts';
import { unseenFields, unseenNote } from '../packages/unnamed-fields.ts';
import { overwrittenKeys } from './erased-types.ts';
import { calleeText } from '../owners/record-slots.ts';

// ---------------------------------------------------------------------------
// Typed positions: every place a value is handed on with a type of its own
// ---------------------------------------------------------------------------

/**
 * The type a generic callee takes an input as at a call that names its type arguments (`formatAll<{ details: { summary:
 * string } }>(formats, todo)`, `<List<Row> items={todos} />`), where that is a structural type: what it names is
 * selected, as for a function that declares that type itself. Undefined where the call names none, the callee is a
 * library's, or the type is loose (a type parameter, `unknown`) or the schema's own (followed where it is read).
 */
export function instantiatedAt(mod: ModuleAnalysis, node: CallLike, index: number, name: string | undefined): Sync.Type | undefined {
  // (A library's own type arguments, `new Map<string, any>(entries)`, are its business: see `sinkInput`.)
  if (!(node as { typeArguments?: readonly Ast.Node[] }).typeArguments?.length || isExternalCallLike(mod, node)) return undefined;
  let type: Sync.Type | undefined = mod.facts.parameterType(signatureOf(mod, node), index);
  if (name !== undefined) type = mod.facts.propertyType(withoutNullish(mod, type), name);
  if (!type || isLoose(mod, type) || mod.facts.direct(withoutNullish(mod, type)).length) return undefined;
  return type;
}

/**
 * Whether an expression is handed on as a value to a place that may have a type of
 * its own: an initializer, a return value, an argument, a JSX attribute or child, an
 * object or array literal member, a cast's operand, the right side of an assignment,
 * a default value, a yielded or awaited value. Which of these does have a type, and
 * which one, the checker says (`getContextualType`), so every syntax for them is
 * covered by the same check. Wrappers that pass a value through (parentheses, `!`,
 * `?:`, `&&`, `||`, `??`) are not positions: the wrapper is, with all it can be.
 */
export function isFlowPosition(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const parent = node.parent;
  if (!parent) return false;
  switch (parent.kind) {
    case k.VariableDeclaration:
    case k.PropertyDeclaration:
      // Without an annotation the declaration's type is the value's own (or its pattern's).
      return same((parent as Ast.VariableDeclaration).initializer, node) && !!(parent as Ast.VariableDeclaration).type;
    case k.Parameter:
    case k.BindingElement:
      return same((parent as Ast.ParameterDeclaration).initializer, node);
    case k.ReturnStatement:
    case k.YieldExpression:
    case k.AwaitExpression:
    case k.SpreadElement:
    case k.SpreadAssignment:
    case k.JsxSpreadAttribute:
    case k.ExportAssignment:
    case k.AsExpression:
    case k.SatisfiesExpression:
    case k.TypeAssertionExpression:
      return same((parent as Ast.ReturnStatement).expression, node);
    case k.JsxExpression:
      return same((parent as Ast.JsxExpression).expression, node);
    case k.ArrowFunction:
      return same((parent as Ast.ArrowFunction).body, node);
    case k.CallExpression:
    case k.NewExpression:
      return !!(parent as Ast.CallExpression).arguments?.some((arg) => same(arg, node));
    case k.PropertyAssignment:
      return same((parent as Ast.PropertyAssignment).initializer, node);
    case k.ShorthandPropertyAssignment:
      return same((parent as Ast.ShorthandPropertyAssignment).name, node);
    case k.ArrayLiteralExpression:
      return true;
    case k.BinaryExpression: {
      const binary = parent as Ast.BinaryExpression;
      return isAssignment(mod, binary) && same(binary.right, node);
    }
  }
  return false;
}

/**
 * Selects what the type of each place a value is handed on to can read
 * (`const v: { text: string } = todo`, `return todo` from a function declared to
 * return `{ text: string }`, `todo as { text: string }`, `list.push(todo)` into a
 * `{ text: string }[]`, ...). The place's type is the checker's contextual type, with
 * type arguments filled in. Parts typed as schema data are traced where they are
 * read; calls into code out of sight are checked by `spreadsFor` with what the
 * callee declares.
 */
export function sinkFlows(mod: ModuleAnalysis, candidates: readonly Ast.Node[]): void {
  const k = mod.kind;
  const values: Ast.Node[] = [];
  for (const node of candidates) {
    // The helper's actual reads already selected these fields, even when its declared input is an unbounded record.
    if (mod.indexedInputs.has(keyOf(node)) || mod.anyHandedAt.has(keyOf(node))) continue;
    if (!carriedAt(mod, node).length && !(mayHoldSchema(mod, node) && typeHolds(mod, typeAt(mod, node))) && !libraryHolds(mod, node)) continue;
    // The value of a data context's provider: what its readers read is selected member by member (`spreadContextReaders`).
    if (providedValue(mod, node)) continue;
    if (ofPattern(mod, node)) continue;
    // A spread into an element's props with attributes written after it: what it passes is checked property by
    // property without those (`spreadPassThrough`), as what they override is not read from it.
    if (node.parent?.kind === k.JsxSpreadAttribute) {
      const attributes = (node.parent.parent as Ast.JsxAttributes).properties;
      if (attributes.slice(attributes.indexOf(node.parent as Ast.JsxSpreadAttribute) + 1).some((other) => other.kind === k.JsxAttribute)) continue;
    }
    values.push(node);
  }
  const types = contextualTypes(mod, values);
  for (const [index, node] of values.entries()) {
    const expected = types[index];
    // `any` by another name where the data is put (`const v: Loose = todo`, `todo as Loose`), or a return type with
    // `any` (`function get(): any`): TACTIQL1160. (`any` written on a const or a cast is `checkAnyTyped`'s.)
    if (expected && expected.flags & mod.host.backend.sync.TypeFlags.Any && anyByName(mod, node)) {
      anyInside(mod, node);
      continue;
    }
    if (expected && cannotHold(mod, expected, node)) {
      anyInside(mod, node);
      continue;
    }
    if (!expected || isLoose(mod, expected) || mod.facts.carried(expected).length) continue;
    // (What is written after a spread is not read from what is spread.)
    sink(mod, node, expected, undefined, node.parent?.kind === k.SpreadAssignment ? overwrittenKeys(mod, node) : undefined);
  }
}

/**
 * Whether a value stands in an object or list taken apart where it is written (`const { author, text } = { ...todo,
 * author: viewer }`): the place has no type of its own, the checker gives it the pattern's names, each any. What the
 * pattern reads is followed as any pattern's is.
 */
function ofPattern(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const passes = new Set<number>([k.SpreadAssignment, k.SpreadElement, k.PropertyAssignment, k.ShorthandPropertyAssignment, k.ObjectLiteralExpression,
    k.ArrayLiteralExpression, k.ParenthesizedExpression, k.NonNullExpression, k.ConditionalExpression]);
  let at = node;
  while (at.parent && passes.has(at.parent.kind)) at = at.parent;
  const declaration = at.parent as Ast.VariableDeclaration | undefined;
  return declaration?.kind === k.VariableDeclaration && !same(at, node) && !declaration.type && declaration.name.kind !== k.Identifier;
}

/**
 * Whether schema data is put where no object fits (`<Rows todos={todos} />` to `{ todos: null }`, `show(todo as never)`):
 * what is read of it there is cast from that type, so not followed (TACTIQL1160). The type checker refuses it too, but for
 * `never`. Not what a function written for `() => void` returns: its caller drops it.
 */
function cannotHold(mod: ModuleAnalysis, expected: Sync.Type, node: Ast.Node): boolean {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  const type = constraintOf(mod, expected);
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  if (!members.every((member) => member.flags & TypeFlags.Never || primitiveType(mod, member)) || !carriedAt(mod, node).length) return false;
  const returned = node.parent?.kind === k.ReturnStatement || node.parent?.kind === k.ArrowFunction;
  return !returned || !members.some((member) => member.flags & TypeFlags.Void);
}

/**
 * Whether what is assigned goes to a variable the checker types by its assignments (`let picked = null; picked = todo`,
 * `const rows = []; rows[0] = todo`), with a type at each use: the uses are followed by it. Not where a use is typed any
 * (a function that runs before the assignment, a project without `noImplicitAny`), or null by a checker that does not see
 * another function's assignment (`let last = null; todos.forEach((todo) => { last = todo; }); last`).
 */
export function typedByFlow(mod: ModuleAnalysis, target: Ast.Node): boolean {
  const k = mod.kind;
  const inner = skipOuter(mod, target);
  const name = inner.kind === k.ElementAccessExpression ? skipOuter(mod, (inner as Ast.ElementAccessExpression).expression) : inner;
  const symbol = name.kind === k.Identifier ? symbolAt(mod, name) : undefined;
  const declaration = symbol?.valueDeclaration?.resolve() as Ast.VariableDeclaration | undefined;
  if (!symbol || declaration?.kind !== k.VariableDeclaration || declaration.type || declaration.getSourceFile().fileName !== mod.file) return false;
  const initial = declaration.initializer && skipOuter(mod, declaration.initializer);
  if (initial && initial.kind !== k.NullKeyword && !(initial.kind === k.Identifier && (initial as Ast.Identifier).text === 'undefined') &&
    !(initial.kind === k.ArrayLiteralExpression && !(initial as Ast.ArrayLiteralExpression).elements.length)) return false;
  const written = (use: Ast.Node): boolean => {
    const parent = use.parent!;
    if (parent.kind === k.BinaryExpression) return isAssignment(mod, parent) && same((parent as Ast.BinaryExpression).left, use);
    if (parent.kind === k.ElementAccessExpression) return same((parent as Ast.ElementAccessExpression).expression, use) && written(parent);
    return parent.kind === k.PropertyAccessExpression && ['push', 'unshift', 'length'].includes((parent as Ast.PropertyAccessExpression).name.text);
  };
  const { TypeFlags } = mod.host.backend.sync;
  const untyped = (type: Sync.Type): boolean => !!(type.flags & TypeFlags.Any) || (mod.facts.isArray(type) && mod.facts.typeArguments(type).some(untyped));
  const around = (node: Ast.Node): Ast.Node => {
    let at = node.parent!;
    while (at.parent && !isFunctionBoundary(mod, at)) at = at.parent;
    return at;
  };
  const unseen = (use: Ast.Node, type: Sync.Type) => (type.flags & TypeFlags.Never || primitiveType(mod, type)) && !same(around(use), around(target));
  return symbolReferences(mod, symbol).every((handle) => {
    const use = handle.resolve();
    if (!use) return false;
    if (same(use, declaration.name) || written(use)) return true;
    const type = typeAt(mod, use);
    return !untyped(type) && !unseen(use, type);
  });
}

/** Ask about the values that can carry data together, in source order. */
export function contextualTypes(mod: ModuleAnalysis, values: readonly Ast.Node[]): (Sync.Type | undefined)[] {
  if (values.length === 1) return [mod.checker.getContextualType(values[0]! as Ast.Expression)];
  return mod.host.batch(values.map((value) => mod.checker.getContextualType.gen(value as Ast.Expression)));
}

/**
 * A container a library makes of the data (`Object.groupBy(todos, ...)`, `new Map(...)`), written where a type of the
 * project types it (`const byDone: Partial<Record<string, { text: string }[]>> = Object.groupBy(...)`): it holds schema
 * types its own type names (`Partial<Record<string, Todo[]>>`), so what that place reads of them is selected.
 */
export function libraryHolds(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const inner = skipOuter(mod, node);
  if (inner.kind !== k.CallExpression && inner.kind !== k.NewExpression) return false;
  return isExternalCallLike(mod, inner as CallLike) && heldTypenames(mod, typeAt(mod, inner)).length > 0;
}

/** Whether an expression is the `value` of a provider of a data context: `<Ctx value={value}>`. */
function providedValue(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  let expression = node;
  while (expression.parent.kind === k.ParenthesizedExpression || expression.parent.kind === k.AsExpression ||
    expression.parent.kind === k.SatisfiesExpression || expression.parent.kind === k.NonNullExpression) expression = expression.parent;
  const container = expression.parent;
  if (container.kind !== k.JsxExpression || container.parent.kind !== k.JsxAttribute) return false;
  const attribute = container.parent as Ast.JsxAttribute;
  if (attribute.name.kind !== k.Identifier || (attribute.name as Ast.Identifier).text !== 'value') return false;
  const named = providerNamed(mod, attribute.parent.parent);
  return !!named && !!dataContext(mod, named);
}

/** Types that say nothing about which fields a value has: `any`, `unknown`, `{ [key: string]: ... }`. */
export function isErased(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags, IndexKind } = mod.host.backend.sync;
  if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
  if (!(type.flags & TypeFlags.Object) || mod.facts.isList(type)) return false;
  return !mod.checker.getPropertiesOfType(type).length && !!mod.checker.getIndexTypeOfType(type, IndexKind.String);
}

/**
 * `JSON.parse(JSON.stringify(todo)) as { text: string }`: schema data went through a
 * type that says nothing about its fields and comes back typed. Which fields the code
 * then reads cannot be followed back to the data. Why, for such a cast; undefined
 * when the cast is not one.
 */
export function erasure(mod: ModuleAnalysis, cast: Ast.Node): string | undefined {
  const key = keyOf(cast);
  const known = mod.erasures.get(key);
  if (known !== undefined) return known ?? undefined;
  mod.erasures.set(key, null);
  const k = mod.kind;
  const operand = (cast as Ast.AsExpression).expression;
  const target = typeAt(mod, cast);
  if (!isErased(mod, typeAt(mod, operand)) || isLoose(mod, target) || isErased(mod, target)) return undefined;
  // Schema data handed on whole somewhere inside: not just a field read off it (`todo.id`).
  const inputs: Ast.Node[] = [];
  const visit = (node: Ast.Node) => {
    if (isFunctionBoundary(mod, node)) return;
    const parent = node.parent;
    const receiver =
      parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression || parent.kind === k.CallExpression) &&
      same((parent as Ast.PropertyAccessExpression).expression, node);
    if (!receiver && node.kind !== k.ObjectLiteralExpression && (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression ||
        node.kind === k.ElementAccessExpression || node.kind === k.CallExpression)) {
      inputs.push(node);
    }
    node.forEachChild(visit);
  };
  operand.forEachChild(visit);
  prefetchTypes(mod, inputs);
  const held = (node: Ast.Node) => carriedAt(mod, node).length > 0 || typeHolds(mod, typeAt(mod, node));
  // Through `Object.fromEntries(Object.entries(todo))`: the data handed to the innermost call, and the calls named, on an
  // alias as on an interface (where what Object.entries gives back is typed `any`).
  const through: string[] = [];
  let inner: Ast.Node = operand;
  for (let call = entriesCall(mod, inner); call; call = entriesCall(mod, inner)) {
    through.unshift(call.name);
    inner = call.argument;
  }
  const input = (through.length > 0 && held(inner) ? skipOuter(mod, inner) : undefined) ?? inputs.find(held);
  if (!input) return undefined;
  // A copy keeps what the value is: a list's is a list ({ ...todos } has no map() at run time), a promise has none.
  const given = withoutNullish(mod, typeAt(mod, input));
  const copy = mod.facts.isList(given) ? ` (or a copy, [...${textOf(mod, input)}])`
    : mod.facts.propertySymbol(given, 'then') ? '' : ` (or a copy like { ...${textOf(mod, input)} })`;
  const why =
    `"${textOf(mod, input)}" passes through ${through.length ? through.join(' and ') : mod.checker.typeToString(typeAt(mod, operand))} here and comes back typed as ` +
    `${mod.checker.typeToString(target)}, so the fields read from it cannot be followed back to the query. ` +
    `Use "${textOf(mod, input)}" itself${copy} instead of a round trip through an untyped value`;
  mod.erasures.set(key, why);
  return why;
}

/**
 * `Object.entries(x)`, `Object.values(x)`, `Object.fromEntries(x)`: calls that give back what they are given as entries or
 * values, under a type that names no field. (`Object.keys` gives back names only, no data.)
 */
function entriesCall(mod: ModuleAnalysis, node: Ast.Node): { name: string; argument: Ast.Node } | undefined {
  const inner = skipOuter(mod, node);
  if (inner.kind !== mod.kind.CallExpression || (inner as Ast.CallExpression).arguments.length !== 1) return undefined;
  const member = calleeMember(mod, (inner as Ast.CallExpression).expression);
  if (!member?.name || !['entries', 'values', 'fromEntries'].includes(member.name) || !isGlobalObject(mod, member.receiver, 'Object')) return undefined;
  return { name: `Object.${member.name}`, argument: (inner as Ast.CallExpression).arguments[0]! };
}

/** Whether `node` is such a call, inside such calls, that a cast which erases the data holds (`erasure`). */
export function erasedAround(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  if (!entriesCall(mod, node)) return false;
  let outer = node;
  while (outer.parent?.kind === k.ParenthesizedExpression || (outer.parent && same(entriesCall(mod, outer.parent)?.argument, outer))) outer = outer.parent!;
  const cast = outer.parent;
  return !!cast && (cast.kind === k.AsExpression || cast.kind === k.TypeAssertionExpression) &&
    same((cast as Ast.AsExpression).expression, outer) && !!erasure(mod, cast);
}

/**
 * Schema data given the type `any` (TACTIQL1160): an annotation on the `const` it is
 * declared with, a cast, or a parameter of a callback that gets it. Reads of an `any` are
 * not reads of the schema type, so nothing after it is followed and only key fields are
 * fetched. A cast on the way to another type (`x as any as Todo`) is not one.
 */
/** The call of a library function (not one of the generated module's) that a cast is an argument of. */
function libraryArgument(mod: ModuleAnalysis, cast: Ast.Node): Ast.CallExpression | Ast.NewExpression | undefined {
  const k = mod.kind;
  let argument = cast;
  while (argument.parent?.kind === k.ParenthesizedExpression) argument = argument.parent;
  const call = argument.parent;
  if (call?.kind !== k.CallExpression && call?.kind !== k.NewExpression) return undefined;
  if (!(call as Ast.CallExpression).arguments?.some((arg) => same(arg, argument))) return undefined;
  const declaration = signatureOf(mod, call as CallLike).declaration;
  return declaration && isExternalPath(declaration.path) ? call as Ast.CallExpression : undefined;
}

/** The element whose prop a cast is the value of (`<X value={todo as never}>`). */
function attributeOf(mod: ModuleAnalysis, cast: Ast.Node): Ast.JsxOpeningElement | Ast.JsxSelfClosingElement | undefined {
  const k = mod.kind;
  let value = cast;
  while (value.parent?.kind === k.ParenthesizedExpression) value = value.parent;
  const attribute = value.parent?.kind === k.JsxExpression ? value.parent.parent : undefined;
  const element = attribute?.kind === k.JsxAttribute ? attribute.parent?.parent : undefined;
  return element?.kind === k.JsxOpeningElement || element?.kind === k.JsxSelfClosingElement ? element as Ast.JsxOpeningElement : undefined;
}

export function checkAnyTyped(mod: ModuleAnalysis, casts: readonly Ast.Node[]): void {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  const isAny = (type: Ast.Node | undefined): type is Ast.Node => !!type && type.kind === k.AnyKeyword;
  const shown = (type: Sync.Type) => mod.checker.typeToString(type);
  for (const cast of casts) {
    const type = (cast as Ast.AsExpression).type;
    // `Object.groupBy(todos as never, ...)`: a library's types then say nothing of the data its result holds.
    // So a prop (`<Ctx.Provider value={todo as never}>`): never fits the prop's type, whatever it says.
    const into = type?.kind === k.NeverKeyword ? libraryArgument(mod, cast) ?? attributeOf(mod, cast) : undefined;
    if (!isAny(type) && !into) continue;
    let parent = cast.parent;
    while (parent && parent.kind === k.ParenthesizedExpression) parent = parent.parent;
    if (parent && (parent.kind === k.AsExpression || parent.kind === k.TypeAssertionExpression || parent.kind === k.SatisfiesExpression)) continue;
    const operand = (cast as Ast.AsExpression).expression;
    if (!carriedAt(mod, operand).length) continue;
    // (`<any>todos` is written before what it casts.)
    const removed = cast.kind === k.TypeAssertionExpression ? { start: cast.getStart(mod.sourceFile), end: operand.getStart(mod.sourceFile) } : { start: operand.end, end: cast.end };
    reportAt(mod, 'error', codes.typedAny, cast,
      `"${shortText(mod, operand)}" is schema data (${shown(typeAt(mod, operand))}) cast to ${into ? `never on its way into ${into.kind === k.JsxOpeningElement || into.kind === k.JsxSelfClosingElement ? `<${shortText(mod, (into as Ast.JsxOpeningElement).tagName)}>` : `${shortText(mod, (into as Ast.CallExpression).expression)}()`}` : 'any'} here, ` +
        `so the fields read from it ${into ? 'where the call\'s result is used ' : ''}cannot be followed back to the query and are not fetched. ` +
        `Remove the cast; to name its type, use ${shown(typeAt(mod, operand))}${importNote(mod, shown(typeAt(mod, operand)), mod.file)}.`,
      { recipe: into ? 'remove-never-cast' : 'remove-any', fix: { description: 'Remove the cast', edits: [{ file: mod.file, ...removed, text: '' }] } });
  }
  const visit = (node: Ast.Node) => {
    if (node.kind === k.VariableDeclaration) {
      const declaration = node as Ast.VariableDeclaration;
      const initializer = declaration.initializer;
      if (isAny(declaration.type) && initializer && carriedAt(mod, initializer).length) {
        const type = shown(typeAt(mod, initializer));
        reportAt(mod, 'error', codes.typedAny, declaration.type,
          `"${textOf(mod, declaration.name)}" holds schema data (${type}) typed any here, so the fields read from it cannot be followed ` +
            `back to the query and are not fetched. Remove the annotation, or type it as ${type}${importNote(mod, type, mod.file)}.`,
          { recipe: 'remove-any', fix: { description: 'Remove the annotation', edits: [{ file: mod.file, start: declaration.name.end, end: declaration.type.end, text: '' }] } });
      }
    }
    node.forEachChild(visit);
  };
  mod.sourceFile.forEachChild(visit);
  // A callback's parameter typed any, or with any in place of data inside it, where it is called with schema data:
  // `todos.map((todo: any) => ...)`, `({ author }: { author: any }) => ...`, a rest list or tuple of them
  // (`(...todo: readonly any[]) => ...`), an index (`Record<string, any>`); and `arguments` past the parameters a function
  // names (`function () { return arguments[0].text; }`), which the checker types any.
  const plain = new Set<Ast.SyntaxKind>([k.StringKeyword, k.NumberKeyword, k.BooleanKeyword, k.BigIntKeyword, k.UnknownKeyword, k.ObjectKeyword, k.VoidKeyword,
    k.UndefinedKeyword, k.NeverKeyword, k.SymbolKeyword, k.FunctionType, k.LiteralType]);
  const written = (fn: Ast.Node) => fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression ? []
    : (fn as Ast.ArrowFunction).parameters.filter((parameter) => !!parameter.type && !plain.has(parameter.type.kind));
  prefetchTypes(mod, mod.functions.flatMap((fn) => written(fn)));
  const holdsAny = (type: Sync.Type, source?: Sync.Type) => anyStands(mod, type, source) || anyIndexed(mod, type);
  // (`({ id }: { id: string; author: any }) => id`: only what the pattern names is read.)
  const reads = (name: Ast.Node, type: Sync.Type, given: Sync.Type): boolean => {
    const elements = name.kind === k.ObjectBindingPattern && !(type.flags & TypeFlags.Any) ? (name as Ast.ObjectBindingPattern).elements : undefined;
    if (!elements || elements.some((element) => !!element.dotDotDotToken || element.propertyName?.kind === k.ComputedPropertyName)) return holdsAny(type, given);
    return elements.some((element) => {
      const property = nameOfProperty(mod, (element.propertyName ?? element.name) as Ast.PropertyName);
      const own = property === undefined ? undefined : mod.facts.propertyType(withoutNullish(mod, type), property);
      const from = property === undefined ? undefined : mod.facts.propertyType(withoutNullish(mod, given), property);
      return property === undefined || !!own && !!from && mod.facts.carried(from).length > 0 && reads(element.name!, own, from);
    });
  };
  for (const fn of mod.functions) {
    if (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression) continue;
    const annotated = written(fn).filter((parameter) => isAny(parameter.type) || holdsAny(typeAt(mod, parameter)));
    const args = fn.kind === k.FunctionExpression ? argumentsUse(mod, fn) : undefined;
    if (!annotated.length && !args) continue;
    const contextual = mod.checker.getContextualType(fn as Ast.Expression);
    const signature = contextual && !(contextual.flags & TypeFlags.Any) ? mod.facts.callSignaturesOf(contextual)[0] : undefined;
    if (!signature) continue;
    if (args) {
      const index = signature.parameters.findIndex((_, at) => at >= fn.parameters.length && mod.facts.carried(mod.facts.parameterType(signature, at)).length > 0);
      if (index >= 0) {
        const expected = shown(mod.facts.parameterType(signature, index));
        const names = fn.parameters.map((parameter) => textOf(mod, parameter.name));
        while (names.length < index) names.push(`_${names.length}`);
        reportAt(mod, 'error', codes.typedAny, args,
          `"arguments" gets schema data (${expected}) at ${index}, past the parameters this function names, and is typed any, so the ` +
            `fields read from it cannot be followed back to the query and are not fetched. Name the parameter instead, ` +
            `\`function (${[...names, 'value'].join(', ')}) { ... }\`, and read it by its name.`,
          { recipe: 'type-parameter' });
      }
    }
    for (const parameter of annotated) {
      const own = typeAt(mod, parameter);
      const parts = parameter.dotDotDotToken ? mod.facts.typeArguments(own) : [own];
      const first = fn.parameters.indexOf(parameter);
      const index = parts.findIndex((part, at) => {
        const given = mod.facts.parameterType(signature, first + at);
        return mod.facts.carried(given).length > 0 && (parameter.dotDotDotToken ? holdsAny(part, given) : reads(parameter.name, part, given));
      });
      if (index < 0) continue;
      const expected = mod.facts.parameterType(signature, first + index);
      const whole = !!(parts[index]!.flags & TypeFlags.Any);
      reportAt(mod, 'error', codes.typedAny, parameter.type!,
        `"${textOf(mod, parameter.name)}" gets schema data (${shown(expected)}) and is typed ${whole ? 'any' : textOf(mod, parameter.type!)} here, ` +
          `${whole ? '' : 'where any stands for data inside it, '}so the fields read from it cannot be ` +
          `followed back to the query and are not fetched. Remove the annotation, or type it as ${shown(expected)}${importNote(mod, shown(expected), mod.file)}.`,
        { recipe: 'type-parameter', fix: { description: 'Remove the annotation', edits: [{ file: mod.file, start: parameter.name.end, end: parameter.type!.end, text: '' }] } });
    }
  }
}

/**
 * A built-in that reads every field of the object it is given, handed by value where it is called with schema data
 * (`todos.map(JSON.stringify)`, also by another name: `const { keys } = Object; todos.map(keys)`, see `wholeReaderOf`; a
 * generic helper of the project given it so, see `helperCalls`): TACTIQL1351, as for
 * `todos.map((todo) => JSON.stringify(todo))`. (Was: nothing said, and only what other code read was fetched.)
 */
export function checkWholeReadersHanded(mod: ModuleAnalysis, calls: readonly CallLike[]): void {
  const k = mod.kind;
  for (const node of calls) {
    if (node.kind !== k.CallExpression) continue;
    const call = node as Ast.CallExpression;
    call.arguments.forEach((argument, index) => {
      const reader = wholeReaderOf(mod, argument);
      if (!reader || (!isExternalCallLike(mod, call) && !helperCalls(mod, call, { index, name: undefined }))) return;
      const signature = signatureOf(mod, call);
      if (mod.checker.isUnknownSignature(signature) || index >= signature.parameters.length) return;
      const callables = unionMembers(mod, [withoutNullish(mod, mod.facts.parameterType(signature, index))]).flatMap((type) => mod.facts.callSignaturesOf(type));
      const given = callables.map((callable) => callable.parameters.length ? mod.facts.parameterType(callable, 0) : undefined).find((type) => !!type && heldTypenames(mod, type).length);
      if (!given) return;
      const typenames = heldTypenames(mod, given);
      const list = mod.facts.isList(withoutNullish(mod, given));
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      const fields = `{ ${unseenFields().map((field) => `${field}: ${item}.${field}`).join(', ')} }`;
      const fix = list ? `(${pluralOf(item)}) => ${reader}(${pluralOf(item)}.map((${item}) => (${fields})))` : `(${item}) => ${reader}(${fields})`;
      reportAt(mod, 'error', codes.wholeRead, argument,
        `"${reader}" is handed to ${calleeText(mod, call)}(), which calls it with ${typenames.join(' | ')} data, and it ${reader === 'JSON.stringify' ? 'reads' : 'lists'} ` +
          'every field the object has. The query selects the fields code reads by name, and "every field" is no selection (fields with ' +
          `arguments, objects that refer back), so it would get only what other code happens to read. Pass a function that names the fields: \`${fix}\`.` +
          unseenNote(mod, fix, 'the code reads'),
        { recipe: 'name-the-fields' });
    });
  }
}

