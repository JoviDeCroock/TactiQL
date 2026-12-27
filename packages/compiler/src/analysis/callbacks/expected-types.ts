/**
 * The type a place gives what is handed to it: what a call's parameter, a prop or a member of an object expects of an
 * argument (`expectedAt`), and where in what is handed a type parameter stands.
 */
import type { Slot } from '../analysis-results.ts';
import type { CallLike, FnNode, Input, SinkContext, Target } from '../analysis-types.ts';
import { ELEMENT, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { isCallLike, isFnNode, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { jsxChildren } from '../spreads/held-values.ts';
import { mayHoldSchema } from './passed-through.ts';
import { resolve } from '../resolution/traced-values.ts';
import { declarationOf, signatureOf, typeAt } from '../checker-access.ts';
import { isLoose } from '../packages/selected-types.ts';
import { readsAnything } from '../packages/unnamed-fields.ts';
import { isProvider } from '../packages/unnamed-members.ts';
import { outermost, projectedSlots, projectionBlock } from '../owners/comparators.ts';
import { shortText } from '../provenance.ts';
import { isWithin } from '../resolution/kept-data.ts';

/**
 * An object literal written as an argument that copies schema data (`{ ...todo }`,
 * `{ ...todo, text: 'x' }`), where the callee takes the whole parameter: the data it
 * copies, which the callee's fragment is spread on, as when the data itself is passed.
 * Not when it spreads more than one object, or a property it writes holds schema data,
 * which the fragment spread on the copied data would not select.
 */
export function dataCopyFor(mod: ModuleAnalysis, 
  node: CallLike, input: Input, slot: Slot | undefined, fn: FnNode | undefined,
): { literal: Ast.Node; targets: readonly Target[]; slot: Slot } | typeof REPORTED | undefined {
  const k = mod.kind;
  if (!slot || !carriedAt(mod, input.expression).length) return undefined;
  // A call's object written in place (`done({ ...todo, text: 'x' })`), or an element's props (`<Show {...todo} extra={1} />`
  // for `Show(props: Todo & { extra?: number })`): the props are a copy of the data spread into them.
  const jsx = !isCallLike(mod, node);
  const argument = jsx ? undefined : node.arguments?.[input.index];
  const literal = jsx ? node.attributes : argument && skipOuter(mod, argument);
  if (!literal || (!jsx && literal.kind !== k.ObjectLiteralExpression)) return undefined;
  const properties: readonly Ast.Node[] = jsx ? [...node.attributes.properties, ...jsxChildren(mod, node)] : (literal as Ast.ObjectLiteralExpression).properties;
  // Another member that holds, or may hold, schema data: a spread, or a property written over the copy.
  const other = properties.find((property) => {
    if (same(property, input.expression.parent)) return false;
    let value: Ast.Node | undefined;
    if (property.kind === k.SpreadAssignment || property.kind === k.JsxSpreadAttribute) value = (property as Ast.SpreadAssignment).expression;
    else if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
    else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
    else if (property.kind === k.JsxAttribute) {
      const { name, initializer } = property as Ast.JsxAttribute;
      if (name.kind === k.Identifier && (name as Ast.Identifier).text === 'key') return false;
      if (!initializer || initializer.kind === k.StringLiteral) return false;
      value = initializer.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : initializer;
      if (!value) return false;
    } else if (jsx) {
      // A child: text says nothing; an expression or element may hold data.
      if (property.kind === k.JsxText) return false;
      value = property.kind === k.JsxExpression ? (property as Ast.JsxExpression).expression : property;
      if (!value) return false;
    }
    return !value || carriedAt(mod, value).length > 0 || mayHoldSchema(mod, value);
  });
  const targets = resolve(mod, input.expression).targets;
  if (!other) return targets.length ? { literal, targets, slot } : undefined;
  const callee = jsx ? `<${textOf(mod, node.tagName)}>` : textOf(mod, node.expression);
  const parameter = fn?.parameters[input.index];
  const name = jsx ? 'its props' : parameter?.name.kind === k.Identifier ? `"${textOf(mod, parameter.name)}"` : 'its parameter';
  const what = other.kind === k.SpreadAssignment || other.kind === k.JsxSpreadAttribute ? `also ${jsx ? 'spread' : 'spreads'} "${textOf(mod, (other as Ast.SpreadAssignment).expression)}"`
    : `also ${jsx ? 'hold' : 'holds'} "${textOf(mod, other).split('\n')[0]}"`;
  const spread = skipOuter(mod, input.expression);
  const prop = spread.kind === k.Identifier ? textOf(mod, spread) : 'data';
  const fix = jsx ? `Pass the data as a prop of its own, ${callee.slice(0, -1)} ${prop}={${textOf(mod, input.expression)}} />, typed with the data's type`
    : `Pass the data itself, ${callee}(${textOf(mod, input.expression)}), and give "${callee}" what you would write over it as a parameter of its own`;
  reportAt(mod, 'error', codes.slotNotTraceable, jsx ? input.expression.parent : literal,
    `"${callee}" takes ${name} whole, so what it reads of ${jsx ? 'them' : 'a copy'} is selected on the data ${jsx ? 'spread into them' : 'copied'}, "${textOf(mod, input.expression)}", ` +
    `and ${jsx ? 'they' : 'the copy'} ${what}, which may hold other schema data that would not be selected. ${fix}.`, { recipe: 'pass-data-itself' });
  return REPORTED;
}

/** The type a callee declares for what an input is passed as, before type arguments are inferred. */
export function expectedAt(mod: ModuleAnalysis, context: SinkContext, index: number, name: string | undefined, expression: Ast.Node): Sync.Type | undefined {
  const { node, fn } = context;
  const k = mod.kind;
  let declaration: Ast.Node | undefined = fn;
  if (!declaration) {
    const tag = isCallLike(mod, node) ? undefined : node.tagName;
    // Intrinsic elements (`<div>`) only have attributes the type checker knows.
    if (tag && tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return mod.checker.getContextualType(expression as Ast.Expression);
    const signature = signatureOf(mod, node);
    if (mod.checker.isUnknownSignature(signature)) return undefined;
    declaration = signature.declaration?.resolve();
    if (!declaration) return undefined;
    // A function type of the project inside a generic type (`cell: (row: Row) => ...` of
    // `Column<Row>`): its parameter is the type argument the value was declared with
    // (`Column<Todo>`), and whatever function is stored there reads it.
    const declared = mod.facts.declaredSignature(declaration);
    const own = mod.facts.parameterType(declared, index);
    if (!isExternalPath(declaration.getSourceFile().fileName) && !declared.typeParameters?.length &&
        own.flags & mod.host.backend.sync.TypeFlags.TypeParameter && !isFnNode(mod, declaration)) {
      const instantiated = mod.facts.parameterType(signature, index);
      if (!(instantiated.flags & mod.host.backend.sync.TypeFlags.TypeParameter)) {
        return name === undefined ? instantiated : mod.facts.propertyType(withoutNullish(mod, instantiated), name);
      }
    }
    // A component typed by React's own types (`React.FC<{ row?: any }>`, a class's `Component<any>`, what `forwardRef` or
    // `memo` gives a package): its parameter is the type argument, and where that says nothing of the data, that is what
    // counts. (A context's provider hands its value to the project: said of the context.)
    if (!isCallLike(mod, node) && isExternalPath(declaration.getSourceFile().fileName) &&
        own.flags & mod.host.backend.sync.TypeFlags.TypeParameter && !isProvider(mod, node.tagName)) {
      const instantiated = mod.facts.parameterType(signature, index);
      const { TypeFlags } = mod.host.backend.sync;
      const whole = name === undefined || !!(instantiated.flags & (TypeFlags.Any | TypeFlags.Unknown));
      const at = whole ? instantiated : mod.facts.propertyType(withoutNullish(mod, instantiated), name);
      if (at && !(at.flags & TypeFlags.TypeParameter) && readsAnything(mod, at, 0)) return at;
    }
    // A function value whose type a library declares in a generic type it handed out
    // (`run` of `useAction<A, R>`: `(...args: A) => ...`, a `debounce` result): it is
    // called with the arguments its type was instantiated with, and the function behind
    // it reads them, not the library. Loose only when its own signature is generic.
    if (isExternalPath(declaration.getSourceFile().fileName) && declaration.kind === k.FunctionType && !declared.typeParameters?.length && isLoose(mod, own)) {
      const instantiated = mod.facts.parameterType(signature, index);
      if (!isLoose(mod, instantiated)) {
        return name === undefined ? instantiated : mod.facts.propertyType(withoutNullish(mod, instantiated), name);
      }
    }
  }
  let type: Sync.Type | undefined = mod.facts.parameterType(mod.facts.declaredSignature(declaration), index);
  if (name !== undefined) {
    const generic = withoutNullish(mod, type).isTypeParameter();
    type = withoutNullish(mod, constraintOf(mod, type));
    // A property of an object handed to a place typed `any` (`Response.json({ todos })`) is as loose,
    // and so is one of an object handed to a type parameter (`structuredClone({ todo })`).
    const { TypeFlags } = mod.host.backend.sync;
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) return type;
    // (And one of an object handed to a library's `object`, lodash's `template('<%= todo.text %>')({ todo })`.)
    if (!context.fn && !generic && type.flags & TypeFlags.NonPrimitive) return type;
    type = mod.facts.propertyType(type, name) ?? genericIndexType(mod, type);
  }
  return type;
}

/**
 * The type parameter an index signature holds, before inference: what a property of
 * an object handed to `Object.entries<T>(o: { [key: string]: T })` lands in. The
 * checker's contextual type would be the inferred type argument (the schema type), as
 * if the callee read it.
 */
function genericIndexType(mod: ModuleAnalysis, type: Sync.Type): Sync.Type | undefined {
  const { TypeFlags } = mod.host.backend.sync;
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  for (const member of members) {
    if (!(member.flags & TypeFlags.Object)) continue;
    for (const info of mod.checker.getIndexInfosOfType(member)) if (info.valueType.flags & TypeFlags.TypeParameter) return info.valueType;
  }
  return undefined;
}

/** `expectedAt` for a path into the argument: property names, and `ELEMENT` for the items of a list. */
export function expectedAtPath(mod: ModuleAnalysis, context: SinkContext, index: number, path: readonly string[], expression: Ast.Node): Sync.Type | undefined {
  const first = path[0] === ELEMENT ? undefined : path[0];
  let type = expectedAt(mod, context, index, first, expression);
  for (const segment of path.slice(first === undefined ? 0 : 1)) {
    if (!type) return undefined;
    type = withoutNullish(mod, constraintOf(mod, type));
    if (segment !== ELEMENT) type = mod.facts.propertyType(type, segment);
    else type = mod.facts.isList(type) ? mod.checker.getIndexTypeOfType(type, mod.host.backend.sync.IndexKind.Number) : undefined;
  }
  return type;
}

/** `X | null | undefined` as `X` when one type remains; unlike `getNonNullableType`, never `T & {}`. */
export function withoutNullish(mod: ModuleAnalysis, type: Sync.Type): Sync.Type {
  const { TypeFlags } = mod.host.backend.sync;
  if (!(type.flags & TypeFlags.Union)) return type;
  const rest = (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
  return rest.length === 1 ? rest[0]! : type;
}

export function constraintOf(mod: ModuleAnalysis, type: Sync.Type): Sync.Type {
  return mod.facts.constraintOf(type);
}

/**
 * Why a prop typed with some of a schema type's fields gets no slots one member down (see `projectionHeld`): the use of it
 * the compiler does not follow, by where it is. Ends with what to do, so it is the whole message.
 */
export function projectionBlocked(mod: ModuleAnalysis, context: SinkContext, index: number, name: string | undefined): string | undefined {
  const { fn, node } = context;
  const k = mod.kind;
  if (!fn?.body || name === undefined) return undefined;
  const parameter = fn.parameters[index];
  if (!parameter || parameter.dotDotDotToken || !projectedSlots(mod, typeAt(mod, parameter)).some((slot) => slot.path[0] === name)) return undefined;
  const block = projectionBlock(mod, fn, parameter, name);
  if (!block) return undefined;
  const callee = textOf(mod, isCallLike(mod, node) ? node.expression : node.tagName);
  const at = mod.host.position(block);
  const outer = outermost(mod, block);
  const call = outer.parent?.kind === k.CallExpression && (outer.parent as Ast.CallExpression).arguments.some((argument) => same(argument, outer))
    ? outer.parent as Ast.CallExpression : undefined;
  const by = call ? shortText(mod, (call as Ast.CallExpression).expression) : undefined;
  // Inside what a call is given (`useReactTable({ data: [row] })`): handed to that call, in that part of its argument.
  let part: Ast.Node = outer;
  while (part.parent && [k.ArrayLiteralExpression, k.ObjectLiteralExpression, k.PropertyAssignment, k.ShorthandPropertyAssignment, k.SpreadElement,
    k.SpreadAssignment, k.ParenthesizedExpression].includes(part.parent.kind)) part = part.parent;
  const holder = !call && part !== outer && part.parent?.kind === k.CallExpression &&
    (part.parent as Ast.CallExpression).arguments.some((argument) => same(argument, part)) ? part.parent as Ast.CallExpression : undefined;
  const within = holder ? (outer.parent?.parent?.kind === k.PropertyAssignment ? outer.parent.parent : outer.parent!) : undefined;
  const use = block.kind === k.Parameter ? `takes "${name}" in a parameter it does not name (${at})`
    : call && !same(call.arguments[0], outer) && !same(declarationOf(mod, block), parameter) && !isWithin(mod, block, fn)
      ? `is handed to ${by}() after its first argument (${at}), which calls it with "${name}" out of the compiler's sight`
      : call ? `hands "${name}" to ${by}() (${at}), which the compiler does not follow`
        : holder ? `hands "${name}" to ${shortText(mod, holder.expression)}() in "${shortText(mod, within!)}" (${at}), which the compiler does not follow`
          : `uses "${name}" in "${shortText(mod, outer.parent ?? outer)}" (${at}), which the compiler does not follow`;
  return `"${callee}" ${use}, so what is read there of the schema objects "${name}" holds cannot be added to the query. Hand the fields ` +
    `it reads to "${callee}" as props of their own, or read them in "${callee}" itself, where the compiler follows each read.`;
}

