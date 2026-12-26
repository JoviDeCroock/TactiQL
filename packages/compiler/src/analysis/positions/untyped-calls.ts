/**
 * Calls, tags and props where a type is missing or `any`, and annotated values.
 */
import type { CallLike } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { usesOf } from '../argument-sites.ts';
import { isConstName } from '../bindings/assignments.ts';
import { isCallLike, isFunctionBoundary, isFunctionLiteral, isWrapper, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, prefetchSignatures, prefetchTypes, primitiveOnly, rootOf, signatureOf, symbolAt, typeAt } from '../checker-access.ts';
import { anyByName, anyInside, anyStands } from '../packages/any-places.ts';
import { shortText } from '../provenance.ts';
import { inferredAny } from './inferred-any.ts';
import { resolve } from '../resolution/traced-values.ts';
import { typeHolds } from '../returns/summaries.ts';
import { constraintOf, withoutNullish } from '../callbacks/expected-types.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { calleeOf, writtenArguments } from '../returns/returned-values.ts';
import { callInputs } from '../spreads/call-spreads.ts';
import { calleeFunction } from '../spreads/actions.ts';
import { isExternalCallLike } from '../owners/callbacks-given.ts';
import { plainPropLiteral } from '../callbacks/called-values.ts';
import { primitiveType } from '../module/captures.ts';
import { contextualTypes, typedByFlow } from './flow-positions.ts';
import { erasedDataPath } from './erased-types.ts';

// A local value can be inspected at its expression. For an imported
// function we have the paths in its result that lead to query data.
export type Origin = Ast.Node | { readonly fromQuery: readonly string[] };

export type Origins = () => readonly Origin[];

/**
 * Schema data that a call gives back typed with `any` in it (TACTIQL1160): type arguments with `any` written at the call
 * (`useState<readonly any[]>(todo.steps)`, `new Map<string, any>(...)`), `Object.assign` into an `any`, and a narrowing
 * to a type with `any` in it (`Array.isArray` makes a readonly list `any[]`; `x is any[]`, `asserts x is any[]`), taken
 * from the call's signature as the narrowing takes it.
 */
export function checkAnyCalls(mod: ModuleAnalysis, calls: readonly CallLike[]): void {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  // The first part of an argument that holds schema data (`todo.steps` in `[['k', todo.steps]]`), not inside a function.
  const holding = (argument: Ast.Node): Ast.Node | undefined => {
    if (carriedAt(mod, argument).length) return argument;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node) => {
      if (found || isFunctionBoundary(mod, node)) return;
      if ((node.kind === k.Identifier || node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) && carriedAt(mod, node).length) {
        found = node;
        return;
      }
      node.forEachChild(visit);
    };
    argument.forEachChild(visit);
    return found;
  };
  const covered = (node: Ast.Node) => {
    const start = node.getStart(mod.sourceFile);
    return mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start >= start && diagnostic.end <= node.end);
  };
  // Every type and signature below in a few round trips to the checker, not one per call: the types of the arguments a
  // predicate can narrow and of type arguments, then the signatures of the calls that may narrow.
  const withArguments = calls.filter((each) => (each.kind === k.CallExpression || each.kind === k.NewExpression) &&
    ((each as Ast.CallExpression).arguments ?? []).length > 0) as Ast.CallExpression[];
  // A type predicate narrows a reference (`todos`, `props.todos`, `rows[0]`), not a value written in place.
  const reference = (argument: Ast.Node) => {
    const inner = skipOuter(mod, argument);
    return inner.kind === k.Identifier || inner.kind === k.PropertyAccessExpression || inner.kind === k.ElementAccessExpression;
  };
  prefetchTypes(mod, withArguments.flatMap((call) => [...call.arguments.filter(reference), ...(call.typeArguments ?? [])]));
  // An argument holding schema data or typed unknown (or any), which may hold it.
  const mayNarrow = (call: Ast.CallExpression) => call.kind === k.CallExpression && call.arguments.some((argument) =>
    reference(argument) && (typeAt(mod, argument).flags & (TypeFlags.Unknown | TypeFlags.Any) || carriedAt(mod, argument).length));
  prefetchSignatures(mod, withArguments.filter(mayNarrow));
  for (const call of withArguments) {
    const args = call.arguments;
    const callee = skipOuter(mod, call.expression);
    if (call.typeArguments?.some((argument) => anyStands(mod, typeAt(mod, argument)))) {
      // An argument holding schema data whose own type the type arguments write with any at or below where it holds it
      // (`useState<{ todo: Todo; extra: any }>({ todo, extra: 1 })` keeps no data under any).
      const under = args.find((argument) => !!holding(argument) && call.typeArguments!.some((written) => anyStands(mod, typeAt(mod, written), typeAt(mod, argument))));
      const input = under && holding(under);
      if (!input || covered(call)) continue;
      const written = call.typeArguments.map((argument) => textOf(mod, argument)).join(', ');
      reportAt(mod, 'error', codes.typedAny, call,
        `"${shortText(mod, input)}" is schema data (${mod.checker.typeToString(typeAt(mod, input))}) handed to ${shortText(mod, callee)} with the type ` +
          `argument${call.typeArguments.length > 1 ? 's' : ''} <${written}>, where any stands for it or for data inside it, so the fields read from what comes ` +
          `back cannot be followed back to the query and are not fetched. Leave the type arguments out, or write the data's type in them.`,
        { recipe: 'remove-any' });
      continue;
    }
    if (callee.kind === k.PropertyAccessExpression && textOf(mod, callee) === 'Object.assign' && typeAt(mod, args[0]!).flags & TypeFlags.Any) {
      const input = args.slice(1).map(holding).find(Boolean);
      if (!input || covered(call)) continue;
      reportAt(mod, 'error', codes.typedAny, args[0]!,
        `"${shortText(mod, input)}" is schema data copied by Object.assign into "${shortText(mod, args[0]!)}", which is typed any, so the copy is any and the ` +
          'fields read from it cannot be followed back to the query and are not fetched. Copy it into an object typed by the data: { ...' +
          `${shortText(mod, input)} }.`,
        { recipe: 'remove-any' });
      continue;
    }
    if (!call.typeArguments?.length && inferredAny(mod, call, holding)) continue;
    // A narrowing: only an argument that holds schema data or is typed unknown, which may hold it.
    if (!mayNarrow(call)) continue;
    const signature = signatureOf(mod, call);
    if (mod.checker.isUnknownSignature(signature)) continue;
    const predicate = mod.checker.getTypePredicateOfSignature(signature) as { parameterIndex?: number; type?: Sync.Type } | undefined;
    if (!predicate?.type || predicate.parameterIndex === undefined || !anyStands(mod, predicate.type)) continue;
    const argument = args[predicate.parameterIndex];
    if (!argument || argument.kind === k.SpreadElement || !narrowsAfter(mod, call, signature, argument)) continue;
    const declared = typeAt(mod, argument);
    const carried = carriedAt(mod, argument).length > 0;
    if (!carried && !resolve(mod, argument).targets.length) continue;
    // The narrowing keeps a member that is already of the type, and gives the predicate's type (or both) to the others.
    const members = declared.flags & TypeFlags.Union ? (declared as Sync.UnionOrIntersectionType).getTypes() : [declared];
    const narrowed = members.some((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined)) &&
      (!carried || mod.facts.carried(member).length > 0) && (member.flags & TypeFlags.Unknown || !mod.checker.isTypeAssignableTo(member, predicate.type!)));
    if (!narrowed || covered(call)) continue;
    const own = mod.checker.typeToString(declared);
    reportAt(mod, 'error', codes.typedAny, argument,
      `"${shortText(mod, argument)}" is schema data (${carried ? own : 'typed unknown here'}) that ${shortText(mod, callee)}() narrows to ` +
        `${mod.checker.typeToString(predicate.type)}, where any stands for it or for data inside it, so the fields read from it after that cannot be followed ` +
        `back to the query and are not fetched. ${carried ? `It is ${own} already: read it as it is (test it against null where it may be missing).` : 'Keep the type it has where it comes from instead of unknown, and read it typed.'}`,
      { recipe: 'narrowed-any' });
  }
}

/**
 * Whether a call of a type predicate narrows what comes after it: a condition (`if`, `? :`, a loop's, a case of `switch
 * (true)`, the left of `&&` or `||`, through `!`, parentheses and a comparison with `true` or `false`), a const such a
 * condition tests (`const isList = Array.isArray(todos)`), what an assertion is given (`assert(Array.isArray(todos))`), or,
 * for `asserts`, a statement of its own. As a value (`[Array.isArray(todos)]`) it narrows nothing.
 */
function narrowsAfter(mod: ModuleAnalysis, call: Ast.CallExpression, signature: Sync.Signature, narrowed: Ast.Node): boolean {
  const k = mod.kind;
  if (call.parent?.kind === k.ExpressionStatement) {
    return !!(mod.checker.getReturnTypeOfSignature(signature).flags & mod.host.backend.sync.TypeFlags.Void);
  }
  return narrowsAs(mod, call, narrowed, 0);
}

/** Whether a use of what a condition narrowed (`todos`, `props.todos`) has a type with any in it. */
function usedNarrowed(mod: ModuleAnalysis, narrowed: Ast.Node): boolean {
  const root = rootOf(mod, narrowed);
  const text = textOf(mod, skipOuter(mod, narrowed));
  return root.kind === mod.kind.Identifier && usesOf(mod, root as Ast.Identifier).some((use) => {
    let at: Ast.Node = use;
    while (at.parent && textOf(mod, at) !== text && textOf(mod, at.parent).length <= text.length) at = at.parent;
    return textOf(mod, at) === text && anyStands(mod, typeAt(mod, at));
  });
}

/** `narrowsAfter` for a value that is the predicate's answer: the call, or a const that holds it (where a use of it is narrowed). */
function narrowsAs(mod: ModuleAnalysis, value: Ast.Node, narrowed: Ast.Node, depth: number): boolean {
  const k = mod.kind;
  let at = value;
  for (;;) {
    const parent = at.parent;
    if (!parent) return false;
    if (parent.kind === k.ParenthesizedExpression || parent.kind === k.NonNullExpression || (parent.kind === k.PrefixUnaryExpression && (parent as Ast.PrefixUnaryExpression).operator === k.ExclamationToken)) {
      at = parent;
      continue;
    }
    if (parent.kind === k.BinaryExpression) {
      const binary = parent as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      const other = skipOuter(mod, same(binary.left, at) ? binary.right : binary.left).kind;
      const compared = (operator === k.EqualsEqualsEqualsToken || operator === k.ExclamationEqualsEqualsToken || operator === k.EqualsEqualsToken ||
        operator === k.ExclamationEqualsToken) && (other === k.TrueKeyword || other === k.FalseKeyword);
      if (compared || (operator === k.CommaToken && same(binary.right, at))) {
        at = parent;
        continue;
      }
      if (operator !== k.AmpersandAmpersandToken && operator !== k.BarBarToken) return false;
      if (same(binary.left, at)) return true;
      at = parent;
      continue;
    }
    if (parent.kind === k.IfStatement || parent.kind === k.WhileStatement || parent.kind === k.DoStatement) return same((parent as Ast.IfStatement).expression, at);
    if (parent.kind === k.ConditionalExpression) return same((parent as Ast.ConditionalExpression).condition, at);
    if (parent.kind === k.ForStatement) return same((parent as Ast.ForStatement).condition, at);
    if (parent.kind === k.CaseClause) return same((parent as Ast.CaseClause).expression, at);
    // (TypeScript follows a condition through five consts.)
    if (parent.kind === k.VariableDeclaration) {
      const { name, type } = parent as Ast.VariableDeclaration;
      return depth < 5 && !type && name.kind === k.Identifier && isConstName(mod, name) && usesOf(mod, name as Ast.Identifier).some((use) => narrowsAs(mod, use, narrowed, depth + 1)) &&
        (depth > 0 || usedNarrowed(mod, narrowed));
    }
    if (parent.kind === k.CallExpression && parent.parent?.kind === k.ExpressionStatement) {
      const index = (parent as Ast.CallExpression).arguments.findIndex((argument) => same(argument, at));
      const signature = index < 0 ? undefined : signatureOf(mod, parent as Ast.CallExpression);
      if (!signature || mod.checker.isUnknownSignature(signature)) return false;
      const predicate = mod.checker.getTypePredicateOfSignature(signature) as { parameterIndex?: number } | undefined;
      return predicate?.parameterIndex === index && !!(mod.checker.getReturnTypeOfSignature(signature).flags & mod.host.backend.sync.TypeFlags.Void);
    }
    return false;
  }
}

/**
 * A call of a callee typed any (an import that does not resolve, a name its module does not export, a module declared
 * without types, a value typed any) handed schema data, as an argument or as what a function it is given returns, where
 * what it returns is used, or where it is given a function literal with a parameter typed any it may call with the data
 * (TACTIQL1160): typed any, that data cannot be followed back to the query, and the fields read from it are not fetched.
 * (Otherwise what the callee may read of the data is TACTIQL1096's.)
 */
export function checkUntypedCalls(mod: ModuleAnalysis, calls: readonly CallLike[], tags: readonly Ast.TaggedTemplateExpression[] = []): void {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  const holds = (node: Ast.Node) => carriedAt(mod, node).length > 0 || typeHolds(mod, withoutNullish(mod, typeAt(mod, node)));
  const valueOf = (argument: Ast.Node) => skipOuter(mod, argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument);
  const hands = (argument: Ast.Node): boolean => {
    const value = valueOf(argument);
    if (isFunctionLiteral(mod, value)) return returnsOf(mod, value).some((returned) => holds(returned));
    return holds(value);
  };
  // A function literal whose parameter is typed any (`(t) => t.text` too): the callee may call it with the data.
  const takesAny = (argument: Ast.Node) => {
    const value = valueOf(argument);
    return isFunctionLiteral(mod, value) && value.parameters.some((parameter) => !!(typeAt(mod, parameter).flags & TypeFlags.Any));
  };
  // The callees' types in one round trip, then what the calls of those typed any are given in another.
  const candidates = calls.filter((node) => (node.kind === k.CallExpression || node.kind === k.NewExpression) &&
    !!(node as Ast.CallExpression).arguments?.length && skipOuter(mod, (node as Ast.CallExpression).expression).kind !== k.SuperKeyword &&
    skipOuter(mod, (node as Ast.CallExpression).expression).kind !== k.ImportKeyword) as Ast.CallExpression[];
  // A tag typed any is a callee typed any: its substitutions are its arguments (QA13 #8).
  const tagged = tags.filter((tag) => tag.template.kind === k.TemplateExpression);
  prefetchTypes(mod, [...candidates.map((call) => skipOuter(mod, call.expression)), ...tagged.map((tag) => skipOuter(mod, tag.tag))]);
  const untyped = [
    ...candidates.filter((call) => !!(typeAt(mod, skipOuter(mod, call.expression)).flags & TypeFlags.Any)),
    ...tagged.filter((tag) => !!(typeAt(mod, skipOuter(mod, tag.tag)).flags & TypeFlags.Any)),
  ];
  const argumentsOf = (call: Ast.CallExpression | Ast.TaggedTemplateExpression) => writtenArguments(mod, call).slice(call.kind === k.TaggedTemplateExpression ? 1 : 0);
  prefetchTypes(mod, untyped.flatMap((call) => argumentsOf(call).flatMap((argument) => {
    const value = valueOf(argument);
    return isFunctionLiteral(mod, value) ? returnsOf(mod, value) : [value];
  })));
  for (const call of untyped) {
    const callee = skipOuter(mod, calleeOf(mod, call));
    const input = argumentsOf(call).find(hands);
    if (!input) continue;
    // What it returns, kept (not a statement of its own, not `void`), or a function it may hand the data to.
    let user = call.parent;
    while (user && (isWrapper(mod, user) || user.kind === k.AwaitExpression)) user = user.parent;
    const used = !!user && user.kind !== k.ExpressionStatement && user.kind !== k.VoidExpression;
    const back = used ? undefined : argumentsOf(call).find(takesAny);
    if (!used && !back) continue;
    // (One already says the data is lost there: a cast of what comes back, see `checkErasures`.)
    const start = call.getStart(mod.sourceFile);
    if (mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= start && diagnostic.end >= call.end)) continue;
    const name = shortText(mod, callee);
    const given = valueOf(input);
    const what = isFunctionLiteral(mod, given) ? `what "${shortText(mod, given)}" returns` : `"${shortText(mod, given)}"`;
    const where = back ? `what it calls "${shortText(mod, valueOf(back))}" with` : `what "${shortText(mod, call)}" returns`;
    reportAt(mod, 'error', codes.typedAny, call,
      `"${name}" is typed any here (${whyAny(mod, callee)}) and is handed schema data, ${what}: ${where} may be that data, ` +
        'but typed any it cannot be followed back to the query, so the fields read from it are not fetched. ' +
        `Give "${name}" a type that says what it returns and calls its functions with (fix the import, declare the module's ` +
        'types, or annotate it), or read the fields before the call and hand those.',
      { recipe: 'type-callee' });
  }
}

/**
 * A JSX element is a call of its component: `<Row todo={todo} />` hands `todo` to `Row({ todo })`. A tag typed any (an
 * import that does not resolve, a name its module does not export, a package declared without types, a value typed
 * any) that is no component of the project the compiler follows, given schema data in an attribute, a spread or a
 * child, is TACTIQL1160 as the call is: what the component reads of the data cannot be followed back to the query.
 */
export function checkUntypedTags(mod: ModuleAnalysis, calls: readonly CallLike[]): void {
  const { TypeFlags } = mod.host.backend.sync;
  const elements = calls.filter((node) => !isCallLike(mod, node) && !isIntrinsicTag(mod, node.tagName)) as (Ast.JsxSelfClosingElement | Ast.JsxOpeningElement)[];
  prefetchTypes(mod, elements.map((element) => element.tagName));
  for (const element of elements) {
    if (!(typeAt(mod, element.tagName).flags & TypeFlags.Any)) continue;
    const given = callInputs(mod, element).inputs.find((input) => carriedAt(mod, input.expression).length > 0 ||
      typeHolds(mod, withoutNullish(mod, typeAt(mod, input.expression))));
    // (A tag the compiler already said it cannot see into, TACTIQL1055 with why, `choose(flag ? A : B)` of a `choose` typed any: that.)
    if (!given || calleeFunction(mod, element) || mod.unknownTags.has(element.getStart(mod.sourceFile))) continue;
    const name = shortText(mod, element.tagName);
    const what = shortText(mod, skipOuter(mod, given.expression));
    reportAt(mod, 'error', codes.typedAny, element.tagName,
      `"${name}" is typed any here (${whyAny(mod, element.tagName)}) and is given schema data, "${what}"` +
        `${given.spread ? ' spread into its props' : given.name === 'children' ? ' as a child' : ''}: what it reads of the data cannot be followed back ` +
        `to the query, so those fields are not fetched. Give "${name}" a type (fix the import, declare the module's types, or render a ` +
        'component of this project), or read the fields here and hand those.',
      { recipe: 'type-component' });
  }
}

/** `<div>`, `<my-element>`, `<svg:g>`: an element of the DOM, not a component (`<ui.Tabs>`). */
export function isIntrinsicTag(mod: ModuleAnalysis, tag: Ast.Node): boolean {
  return tag.kind === mod.kind.JsxNamespacedName || tag.kind === mod.kind.Identifier && /^[a-z]|-/.test((tag as Ast.Identifier).text);
}

/**
 * Schema data handed as a prop the component's props do not have (`<Row todo={todo} />` to `Row(props: { label:
 * string })`), or as a property of an object written in a call that its parameter does not have: inside the callee the
 * data is not schema data to the type checker (which says so too), so what the callee reads of it is not fetched.
 * TACTIQL1160 at the prop. Only where the place is typed with properties: not any, unknown, a type parameter or an index
 * signature, which other checks judge.
 */
export function checkUndeclaredProps(mod: ModuleAnalysis, calls: readonly CallLike[]): void {
  const { TypeFlags } = mod.host.backend.sync;
  const loose = TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.Never;
  for (const node of calls) {
    if (!isCallLike(mod, node) && isIntrinsicTag(mod, node.tagName)) continue;
    // (A named input is a JSX attribute or child, or a property of an object literal argument.)
    const inputs = callInputs(mod, node).inputs;
    const holding = inputs.filter((input) => !input.spread && input.name !== undefined && !input.nested &&
      carriedAt(mod, input.expression).length > 0);
    // A spread of an object that holds data in a property (`{...{ todo }}`, `{...extra}`): each such property, by name.
    // Not the component's own props handed on (`{...rest}`), and not the data itself spread (`{...todo}`, its fields).
    const spread = inputs.filter((input) => input.spread && !input.nested && !passedThrough(mod, input.expression) && !carriedAt(mod, input.expression).length)
      .flatMap((input) => dataMembers(mod, input.expression).map((name) => ({ ...input, name, spreadOf: input.expression })));
    holding.push(...spread);
    if (!holding.length) continue;
    const callee = isCallLike(mod, node) ? skipOuter(mod, node.expression) : node.tagName;
    if (typeAt(mod, callee).flags & TypeFlags.Any) continue;
    const signature = signatureOf(mod, node);
    if (mod.checker.isUnknownSignature(signature)) continue;
    for (const input of holding) {
      const place = withoutNullish(mod, constraintOf(mod, mod.facts.parameterType(signature, input.index)));
      if (place.flags & loose) continue;
      const members = place.flags & TypeFlags.Union ? (place as Sync.UnionOrIntersectionType).getTypes() : [place];
      if (members.some((member) => member.flags & loose || !(member.flags & (TypeFlags.Object | TypeFlags.Intersection)) ||
        mod.checker.getIndexInfosOfType(member).length > 0 || mod.facts.propertyType(member, input.name!) !== undefined)) continue;
      // (Through `createElement(Badge, { ... })`: Badge's props.)
      const component = isCallLike(mod, node) && /(^|\.)createElement$/.test(textOf(mod, callee)) && node.arguments?.[0] &&
        skipOuter(mod, node.arguments[0]).kind === mod.kind.Identifier ? textOf(mod, skipOuter(mod, node.arguments[0])) : undefined;
      const props = !isCallLike(mod, node) || component !== undefined;
      const spreadOf = (input as { spreadOf?: Ast.Node }).spreadOf;
      if (spreadOf) {
        const name = component ?? shortText(mod, callee);
        const where = props ? `<${name}>, whose props have no "${input.name}"` : `${name}(), whose parameter has no "${input.name}"`;
        reportAt(mod, 'error', codes.typedAny, spreadOf,
          `"${input.name}" is schema data spread from "${shortText(mod, spreadOf)}" into ${where}: inside ${name} it is not schema data to the type ` +
            `checker, so what ${name} reads of it cannot be followed back to the query and is not fetched. Add "${input.name}" to ` +
            `${props ? 'its props' : 'its parameter'}, typed with the generated type, or leave it out of what is spread.`,
          { recipe: 'declare-prop' });
        continue;
      }
      const at = input.expression.parent?.kind === mod.kind.JsxExpression ? input.expression.parent.parent!.kind === mod.kind.JsxAttribute
        ? (input.expression.parent.parent as Ast.JsxAttribute).name : input.expression : input.expression.parent?.kind === mod.kind.PropertyAssignment
        ? (input.expression.parent as Ast.PropertyAssignment).name : input.expression;
      const name = component ?? shortText(mod, callee);
      const where = props ? `<${name}>, whose props have no "${input.name}"` : `${name}(), whose parameter has no "${input.name}"`;
      reportAt(mod, 'error', codes.typedAny, at,
        `"${input.name}" is handed to ${where}: inside ${name} it is not schema data to the type checker, so what ${name} reads of it ` +
          `cannot be followed back to the query and is not fetched. Add "${input.name}" to ${props ? 'its props' : 'its parameter'}, ` +
          'typed with the generated type, or leave it out.',
        { recipe: 'declare-prop' });
    }
  }
}

/** The properties of a value's type that hold schema data (`todo` of `{ label: string; todo: Todo }`), by name. */
function dataMembers(mod: ModuleAnalysis, value: Ast.Node): string[] {
  const { TypeFlags } = mod.host.backend.sync;
  const type = withoutNullish(mod, typeAt(mod, value));
  if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection))) return [];
  const properties = mod.checker.getPropertiesOfType(type);
  if (!properties.length) return [];
  const types = mod.facts.typesOfSymbols(properties);
  return properties.filter((_, index) => mod.facts.carried(withoutNullish(mod, types[index]!)).length > 0).map((property) => property.name);
}

/** Whether a spread hands on the function's own parameter or a part of it (`{...props}`, `{...rest}`): its props passed through. */
function passedThrough(mod: ModuleAnalysis, value: Ast.Node): boolean {
  const k = mod.kind;
  const root = rootOf(mod, value);
  if (root.kind !== k.Identifier) return false;
  let declaration: Ast.Node | undefined = declarationOf(mod, root);
  while (declaration?.kind === k.BindingElement) declaration = declaration.parent?.parent;
  return declaration?.kind === k.Parameter;
}

/** For `checkUntypedCalls`: why a callee is typed any, as far as its import says. */
export function whyAny(mod: ModuleAnalysis, callee: Ast.Node, depth = 0): string {
  const k = mod.kind;
  const root = rootOf(mod, callee);
  const declaration = root.kind === k.Identifier ? symbolAt(mod, root)?.declarations[0]?.resolve() : undefined;
  // `const keep = untyped.keep`: what it is a copy of.
  const initializer = declaration?.kind === k.VariableDeclaration && !(declaration as Ast.VariableDeclaration).type ? (declaration as Ast.VariableDeclaration).initializer : undefined;
  if (initializer && depth < 4 && rootOf(mod, initializer).kind === k.Identifier) return whyAny(mod, initializer, depth + 1);
  let statement: Ast.Node | undefined = declaration;
  while (statement && statement.kind !== k.ImportDeclaration && statement.kind !== k.SourceFile) statement = statement.parent;
  if (!declaration || statement?.kind !== k.ImportDeclaration) return `"${shortText(mod, callee)}" is a value of type any`;
  const specifier = (statement as Ast.ImportDeclaration).moduleSpecifier;
  // The factory that produced a component can be imported in a different module.
  const from = specifier.getText();
  const module = symbolAt(mod, specifier);
  if (!module) return `the module ${from} it is imported from does not resolve`;
  // (`declare module 'x';` alone: every import of it is any. One declared with a body exports what it says.)
  const ambient = module.declarations.every((handle) => handle.kind === k.ModuleDeclaration && !(handle.resolve() as Ast.ModuleDeclaration | undefined)?.body);
  if (ambient) return `the module ${from} is declared without types`;
  const named = declaration.kind === k.ImportSpecifier ? (declaration as Ast.ImportSpecifier).propertyName ?? (declaration as Ast.ImportSpecifier).name : undefined;
  if (!named) return `what the module ${from} exports is typed any`;
  // An export that is there whose value the checker types any (`export const Session = createContext(...)` where
  // `createContext` does not resolve) is not a missing one: that would send the reader to the wrong file.
  const exported = mod.checker.getExportsOfModule(module).some((symbol) => symbol.name === named.getText());
  return exported ? `what the module ${from} exports as "${named.getText()}" is typed any` : `the module ${from} has no export "${named.getText()}"`;
}

/**
 * A type annotation can lose the type of a member or callback result before
 * any call. Compare the whole value with the type written for it, including
 * the array, function and object literals that sinkFlows leaves out.
 */
export function checkAnnotatedValues(mod: ModuleAnalysis, values: readonly Ast.Node[]): void {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  const annotated: { value: Ast.Node; given: Sync.Type }[] = [];
  for (const value of values) {
    const parent = value.parent;
    if (!parent) continue;
    if (parent.kind === k.NewExpression) {
      if (isExternalCallLike(mod, parent as Ast.NewExpression)) continue;
    } else if (parent.kind !== k.VariableDeclaration && parent.kind !== k.PropertyDeclaration && parent.kind !== k.BinaryExpression &&
      parent.kind !== k.AsExpression && parent.kind !== k.TypeAssertionExpression && !anyByName(mod, value)) continue;
    if (primitiveOnly(mod, value) || plainPropLiteral(mod, value)) continue;
    const given = typeAt(mod, value);
    if (!(given.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union)) || primitiveType(mod, given)) continue;
    // An array of scalars has no object or callback to lose, regardless
    // of the receiving type. Its item type is shared across the module.
    if (mod.facts.isArray(given)) {
      const [item] = mod.facts.typeArguments(given);
      if (item && primitiveType(mod, item)) continue;
    }
    annotated.push({ value, given });
  }
  const targets = contextualTypes(mod, annotated.map(({ value }) => value));
  const factories = new Map<number, 'once' | 'plain' | 'check'>();
  for (const [index, { value, given }] of annotated.entries()) {
    const target = targets[index];
    if (target?.isTypeParameter() && given.flags & TypeFlags.Intersection &&
      (given as Sync.UnionOrIntersectionType).getTypes().some((part) => part.id === target.id)) continue;
    if (!target || target.id === given.id) continue;
    // Code generators assign one factory to a different type per model.
    // If even any loses nothing from this value, expanding every factory
    // method again for each model cannot find an erased field.
    if (value.kind === k.Identifier && given.flags & TypeFlags.Object &&
      mod.facts.callSignaturesOf(given).length && mod.checker.getPropertiesOfType(given).length) {
      const state = factories.get(given.id);
      if (state === 'plain') continue;
      if (!state) factories.set(given.id, 'once');
      else if (state === 'once') {
        const plain = erasedDataPath(mod, given, mod.checker.getAnyType(), () => [], undefined, undefined, [], true) === undefined;
        factories.set(given.id, plain ? 'plain' : 'check');
        if (plain) continue;
      }
    }
    if (erasedDataPath(mod, given, target, () => [value]) === undefined) continue;
    if (value.parent.kind === k.BinaryExpression && typedByFlow(mod, (value.parent as Ast.BinaryExpression).left)) continue;
    anyInside(mod, value);
  }
}

