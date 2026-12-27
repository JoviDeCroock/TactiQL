/**
 * Data a package may read any field of: when that is so, and what the diagnostic says to hand it instead, a misspelt
 * key included.
 */
import { getNamedType, getNullableType, isCompositeType, isListType, type GraphQLField } from 'graphql';
import type { CallLike, FnNode, Input, SinkContext, Target, Value } from '../analysis-types.ts';
import { HOOKS_THAT_DO_NOT_THROW, QUIET_ANY_CALLEES, REPORTED, WHOLE_READERS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { nearestNames } from '../../shared/nearest-names.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { tactiqlPackageOf } from '../../shared/own-packages.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { anyStateCall } from './any-places.ts';
import { isCallLike, isFunctionLiteral, literalKey, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { heldData, listItemTypes, rowsNames } from './row-types.ts';
import { declarationOf, rootOf, signatureOf, typeAt } from '../checker-access.ts';
import { looseData } from './loose-places.ts';
import { isSignalType } from '../queries-as-signals.ts';
import { shortText } from '../provenance.ts';
import { importNote } from '../spreads/handed-functions.ts';
import { assertionPackage } from '../callbacks/passed-through.ts';
import { mentionsTypeParameter } from '../resolution/loose-values.ts';
import { isProvider } from './unnamed-members.ts';
import { expectedAt, withoutNullish } from '../callbacks/expected-types.ts';
import { libraryHook } from '../hoisting/quiet-code.ts';
import { foreignText } from '../places/storage.ts';
import { namedPaths, plainFields } from '../resolution/traced-values.ts';
import { isPlainOperand } from './sinks.ts';
import { packageCode, tagComponent } from '../spreads/returned-items.ts';
import { implementationOf } from '../fragment-arguments.ts';
import { followedFunctions } from '../callbacks/function-values.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { mayBeNullish } from '../places/passed-arguments.ts';
import { selectField } from '../selections.ts';
import { writtenAnew } from '../resolution/object-members.ts';
import { memberOf } from '../resolution/member-types.ts';

/**
 * What a fix writes for the fields that code out of sight reads, where the compiler cannot see which: `<field>`, never
 * fields of the type. Picked from the type, they would pass for the answer, and applied as written the field really read
 * would be missing at run time with nothing said (`template('<%= author.email %>')` handed `{ id: todo.id, name: todo.name }`).
 * Said with `unseenNote`.
 */
export const UNSEEN_FIELD = '<field>';

/**
 * Schema data handed to code outside the project (a declaration without code: a package's, the language's, a
 * `declare`) at a position typed so that it can read any field: `any`, `unknown`, `object`, `{}`, an index signature,
 * a list of those (`<BarChart data={todos}>` with `data?: any[]`). No type says which fields it reads, so none is
 * selected for it: TACTIQL1352, with the fields handed as a plain object. Quiet where the library only compares or
 * keeps the reference, or prints it (`QUIET_ANY_CALLEES`, React's and Preact's hooks: their dependency lists), and
 * where another code says it (TACTIQL1351's serializers and key listers). True when it reported.
 */
export function libraryReadsAnything(mod: ModuleAnalysis, input: Input, context: SinkContext, expected: Sync.Type): boolean {
  const k = mod.kind;
  const node = context.node;
  // (Given to a setter of this module's state typed with any: TACTIQL1160 says it, with the state's type to write.)
  if (anyStateCall(mod, node)) return false;
  // (Spread into an object written in the call, `isEqual({ ...todo }, {})`, it hands every field it has, as itself would.)
  if (input.spread && input.name !== undefined) return false;
  // (Also data typed so that it says nothing of it where it is handed, `rows as readonly unknown[]`, a const annotated
  // so: still the data, and whatever the library's own type, what it is handed tells it nothing of the fields.)
  const typed = heldData(mod, typeAt(mod, input.expression), 0);
  // (A type the library computes from the rest of the call, react-i18next's `<Trans i18nKey="hello" values={todo} />`,
  // names no field where the checker, asked what it is in this call, gives an open type or the data's own back.)
  const computed = typed.length > 0 && computedType(mod, expected);
  if (typed.length && !readsAnything(mod, expected, 0) && !(computed && asksForNothing(mod, input.expression))) return false;
  const carried = typed.length ? typed : looseData(mod, input.expression);
  // A live query's signal handed on is TACTIQL1148's (`checkSignalSites`).
  if (!carried.length || isSignalType(mod, typeAt(mod, input.expression))) return false;
  const signature = signatureOf(mod, node);
  if (mod.checker.isUnknownSignature(signature) || !signature.declaration) return false;
  const path = signature.declaration.path;
  if (path === mod.host.generatedPath || !!tactiqlPackageOf(path)) return false;
  const declaration = signature.declaration.resolve();
  if (!declaration || (declaration as { body?: Ast.Node }).body) return false;
  // A function type written in the project as a prop's or a parameter's (`onPick: (todo: any) => void`; not an interface's
  // method, or a list of them that another module fills): the code that reads what it is given is the
  // project's, and the parameter typed any is the place to type (TACTIQL1160), not a package's that reads what it is handed.
  if (declaration.kind === k.FunctionType && (declaration.parent?.kind === k.PropertySignature || declaration.parent?.kind === k.Parameter) &&
      !isExternalPath(path) && typed.length && expected.flags & mod.host.backend.sync.TypeFlags.Any) {
    const own = mod.checker.typeToString(typeAt(mod, input.expression));
    const parameter = isCallLike(mod, node) ? (declaration as Ast.SignatureDeclaration).parameters?.[input.index] : undefined;
    const name = parameter && parameter.name.kind === k.Identifier ? `"${textOf(mod, parameter.name)}"` : undefined;
    const callee = shortText(mod, isCallLike(mod, node) ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
    reportAt(mod, 'error', codes.typedAny, input.expression,
      `"${shortText(mod, input.expression)}" is schema data (${own}) handed to "${callee}"${name ? `, whose parameter ${name} is typed any` : ', typed any there'}, where any ` +
        `stands for it or for data inside it, so the fields read from it there cannot be followed back to the query and are not fetched. ` +
        `Type ${name ?? 'it'} as ${own} where "${callee}" is typed${importNote(mod, own, mod.file)}.`,
      { recipe: 'type-parameter' });
    return true;
  }
  // A test's assertion typed any or unknown (chai's `expect(val: any)`, node's `deepEqual(actual: unknown)`): it compares
  // the whole value, and a field the expected value has and the fetched one lacks fails it out loud (`ASSERTION_PACKAGES`).
  if (assertionPackage(mod, declaration)) return false;
  // A type guard or assertion (`isComment(value: unknown): value is Comment`) tells what the value is, as TACTIQL1096
  // takes it (`checkSerialized`); a read it guards is selected on the type it narrows to.
  if ((declaration as { type?: Ast.Node }).type?.kind === k.TypePredicate) return false;
  const call = isCallLike(mod, node);
  // (Data typed loosely handed alone to a call whose own type there is a type parameter, `expect<T>(actual: T)`: the
  // package takes it as it takes the data typed, which the test above decides. Not beside other arguments or in an
  // element, whose keys, `sortBy(rows as unknown[], 'text')`, `<Bar dataKey="text">`, nothing ties to its fields.)
  if (!typed.length && call && node.kind === k.CallExpression && (node as Ast.CallExpression).arguments.length === 1 && input.name === undefined) {
    const own = (declaration as Ast.SignatureDeclaration).parameters?.[0];
    if (own && mentionsTypeParameter(mod, withoutNullish(mod, typeAt(mod, own)), 0)) return false;
  }
  const calleeNode = call ? skipOuter(mod, (node as Ast.CallExpression).expression) : (node as Ast.JsxOpeningLikeElement).tagName;
  const owner = calleeNode.kind === k.PropertyAccessExpression ? skipOuter(mod, (calleeNode as Ast.PropertyAccessExpression).expression) : undefined;
  const member = calleeNode.kind === k.PropertyAccessExpression ? (calleeNode as Ast.PropertyAccessExpression).name.text
    : calleeNode.kind === k.Identifier ? (calleeNode as Ast.Identifier).text : undefined;
  const ownerName = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
  const qualified = ownerName ? `${ownerName}.${member}` : member;
  const library = /[\\/]lib\.[\w.]+\.d\.ts$/.test(path);
  if (library && qualified !== undefined && (QUIET_ANY_CALLEES.has(qualified) || (ownerName === 'console') || WHOLE_READERS.has(qualified))) return false;
  // `.call()`, `.apply()`, `.bind()` and `Reflect.apply()` hand the data to the function they run, which is followed
  // or refused as that function (TACTIQL1007, TACTIQL1160), not to themselves.
  if (library && (qualified === 'Reflect.apply' || qualified === 'Reflect.construct' || (owner && (member === 'call' || member === 'apply' || member === 'bind')))) return false;
  // React's and Preact's hooks keep their dependencies to compare them: imported, or declared without code by name.
  if (call && node.kind === k.CallExpression && (libraryHook(mod, node as Ast.CallExpression) || (member !== undefined && !owner && HOOKS_THAT_DO_NOT_THROW.has(member)))) return false;
  const callee = shortText(mod, calleeNode);
  const parameter = call ? (declaration as Ast.SignatureDeclaration).parameters?.[input.index] : undefined;
  const place = input.name !== undefined ? (call ? `"${input.name}" of its argument` : `<${callee} ${input.name}>`)
    : parameter?.name.kind === k.Identifier ? `its parameter "${foreignText(mod, parameter.name)}"` : `its argument ${input.index + 1}`;
  const typeText = computed ? 'by what the rest of the call gives the library' : mod.checker.typeToString(typed.length ? expected : typeAt(mod, input.expression));
  const list = mod.facts.isList(withoutNullish(mod, typeAt(mod, input.expression)));
  // The fields the call names beside the data (`dataKey="votes"`), else two of the type's.
  const written = new Set<string>();
  const look = (value: Ast.Node | undefined) => {
    const key = value && literalKey(mod, value);
    if (key !== undefined && carried.some((type) => !!mod.schema.field(type, key))) written.add(key);
  };
  if (call) {
    for (const argument of (node as Ast.CallExpression).arguments) {
      look(argument);
      const literal = skipOuter(mod, argument);
      if (literal.kind === k.ObjectLiteralExpression) {
        for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.PropertyAssignment) look((property as Ast.PropertyAssignment).initializer);
        }
      }
    }
  } else {
    for (const attribute of (node as Ast.JsxOpeningLikeElement).attributes.properties) {
      const value = attribute.kind === k.JsxAttribute ? (attribute as Ast.JsxAttribute).initializer : undefined;
      look(value?.kind === k.JsxExpression ? (value as Ast.JsxExpression).expression : value);
    }
  }
  // (And the paths the code names around the call, `get(todo, 'author.name')`, kept where they are: see `namedPaths`.)
  const named = [...new Set([...written, ...namedPaths(mod, node, input.expression, carried)])];
  const fields = named.length ? named : fieldsToHand(mod, carried);
  const text = shortText(mod, input.expression);
  const item = carried[0]!.charAt(0).toLowerCase() + carried[0]!.slice(1);
  // Data itself, or an object holding it in a property (`{ todo }` kept in a const, a class component's props).
  const itself = mod.facts.carried(typeAt(mod, input.expression)).length > 0 || !typed.length;
  // (Data cast to a loose type where it is handed, `todos as unknown[]`: the fix starts from what is cast.)
  const baseNode = typed.length ? input.expression : skipOuter(mod, input.expression);
  const base = shortText(mod, baseNode);
  // (Before `.map(...)`: in parentheses unless a member can follow it as written, `(todos as Todo[]).map`.)
  const baseOperand = isPlainOperand(mod, baseNode) ? base : `(${base})`;
  // What a library call made of other data (`fp.omitBy(f, todo)` handed to `fp.get`, its result typed by the fields'
  // types): the plain object goes in where that data does, with the paths named of it, since the paths read of the
  // result are the data's (`fp.omitBy(f, { author: ... })`).
  const made = skipOuter(mod, input.expression);
  const source = made.kind === k.CallExpression ? (made as Ast.CallExpression).arguments.find((argument) =>
    isPlainOperand(mod, skipOuter(mod, argument)) && mod.facts.direct(withoutNullish(mod, typeAt(mod, argument))).length) : undefined;
  const sourceNames = source ? mod.facts.direct(withoutNullish(mod, typeAt(mod, source))) : [];
  const madeText = mod.sourceFile.text.slice(made.getStart(mod.sourceFile), made.end);
  const remade = source && !sourceNames.every((name) => carried.includes(name)) && madeText.length <= 160 && !madeText.includes('\n') ? (() => {
    const paths = namedPaths(mod, node, input.expression, sourceNames);
    const at = source.getStart(mod.sourceFile) - made.getStart(mod.sourceFile);
    const operand = shortText(mod, source);
    const object = `{ ${plainFields(mod, sourceNames, operand, paths.length ? paths : fieldsToHand(mod, sourceNames)).join(', ')} }`;
    return `${madeText.slice(0, at)}${object}${madeText.slice(at + (source.end - source.getStart(mod.sourceFile)))}`;
  })() : undefined;
  const fix = remade ?? (!itself
    ? (list ? undefined : handedObject(mod, input.expression, carried, fields)) ?? `an object of the fields it needs, read by name from "${text}"`
    : list
      ? `${baseOperand}.map((${item}) => ({ ${plainFields(mod, carried, item, fields).join(', ')} }))`
      : `{ ${plainFields(mod, carried, baseOperand, fields).join(', ')} }`);
  reportAt(mod, 'error', codes.libraryAny, input.expression,
    `"${text}" ${itself ? 'is' : 'holds'} ${carried.join(' | ')} data ${input.spread ? 'spread into an object ' : ''}handed to "${callee}" as ${place}, typed ${typeText}, which lets it read any field, and the compiler ` +
      'cannot see which it reads: only the fields the code names are fetched, so a field it reads would be missing at run time. ' +
      (remade ? `Hand "${shortText(mod, source!)}" in as a plain object of the fields read: ${remade}.${unseenNote(mod, remade)}`
        : `Hand it the fields it needs as ${list && itself ? 'plain rows' : 'a plain object'}: ${fix}.${unseenNote(mod, fix)}`),
    { recipe: list ? 'map-to-fields' : 'hand-the-fields' });
  return true;
}

/**
 * Whether what a call or element runs is code the compiler does not see: a package's (`packageCode`), or a function or
 * const of the project declared without code (`declare function Table(...)`), not an overload with an implementation.
 * Not a method of an interface, which the project's own classes may implement.
 */
function codeUnseen(mod: ModuleAnalysis, node: CallLike): boolean {
  const k = mod.kind;
  if (packageCode(mod, node)) return true;
  const bodiless = (declared: Ast.Node | undefined): boolean => {
    if (!declared) return false;
    if (declared.kind === k.FunctionDeclaration) return !(declared as FnNode).body && !implementationOf(mod, declared);
    return declared.kind === k.VariableDeclaration && !(declared as Ast.VariableDeclaration).initializer &&
      !!(declared.parent.parent.flags & mod.host.backend.ast.NodeFlags.Ambient);
  };
  if (!isCallLike(mod, node)) {
    const { fn } = tagComponent(mod, node);
    if (fn) return bodiless(fn);
    const tag = node.tagName;
    return bodiless(tag.kind === k.Identifier ? declarationOf(mod, tag) : undefined);
  }
  const declaration = signatureOf(mod, node).declaration;
  if (!declaration || declaration.path === mod.host.generatedPath || !!tactiqlPackageOf(declaration.path)) return false;
  return bodiless(declaration.resolve());
}

/** The functions written below the top of an object or list literal handed to a call or element (`opts={{ get: () => todo }}`), methods included. */
function functionsWithin(mod: ModuleAnalysis, expression: Ast.Node, name?: string, depth = 0): { name: string | undefined; expression: Ast.Node }[] {
  const k = mod.kind;
  const value = skipOuter(mod, expression);
  if (depth > 4) return [];
  if (value.kind === k.ArrayLiteralExpression) return (value as Ast.ArrayLiteralExpression).elements.flatMap((element) => functionsWithin(mod, element, name, depth + 1));
  if (value.kind === k.ObjectLiteralExpression) {
    return (value as Ast.ObjectLiteralExpression).properties.flatMap((property) => {
      if (property.kind !== k.MethodDeclaration && property.kind !== k.PropertyAssignment) return [];
      const own = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
      if (property.kind === k.MethodDeclaration) return [{ name: own, expression: property as Ast.Node }];
      return functionsWithin(mod, (property as Ast.PropertyAssignment).initializer, own, depth + 1);
    });
  }
  return depth && isFunctionLiteral(mod, value) ? [{ name, expression: value }] : [];
}

/** The type the place of an object literal gives one of its methods. */
function methodExpected(mod: ModuleAnalysis, method: Ast.MethodDeclaration): Sync.Type | undefined {
  const { TypeFlags } = mod.host.backend.sync;
  const holder = mod.checker.getContextualType(method.parent as Ast.Expression);
  if (!holder || holder.flags & (TypeFlags.Any | TypeFlags.Unknown)) return holder;
  const name = nameOfProperty(mod, method.name);
  return name === undefined ? undefined : mod.facts.propertyType(withoutNullish(mod, holder), name);
}

/**
 * Schema data that a function handed to code out of sight returns where that code's type lets it read anything
 * (react-virtualized's `rowGetter: (info: Index) => any`, whose rows come back to a `<Column cellRenderer>` typed any, or
 * are read by its `dataKey`): no type says which fields it reads, so none would be fetched. TACTIQL1352 at what is
 * returned, with the fields returned as a plain object. Each return of a block, both sides of a conditional, a module
 * helper's result. Not where the return type is `void` (the value is dropped), a type parameter or a type that names
 * the data (followed as any callback), nor for a scalar read off the data, nor for what the function returns of its own
 * parameters: the code it is handed to gave it that (lodash's iteratees return `NotVoid`, which is unknown:
 * `sortBy(todos, (todo) => todo.author)`), and what it reads of its own data is the call's that handed it over.
 */
export function returnedToAnything(mod: ModuleAnalysis, node: CallLike, inputs: readonly Input[]): void {
  const k = mod.kind;
  // (A name, only where its declaration may be a function the compiler follows: `rows = todos.filter(...)` is not one,
  // and asking the checker for every name handed to a package would cost each module a round trip.)
  const mayBeFunction = (name: Ast.Node): boolean => {
    const declared = declarationOf(mod, name);
    if (!declared) return false;
    if (declared.kind === k.FunctionDeclaration) return true;
    const initializer = declared.kind === k.VariableDeclaration ? (declared as Ast.VariableDeclaration).initializer : undefined;
    if (!initializer) return false;
    const value = skipOuter(mod, initializer);
    return isFunctionLiteral(mod, value) || [k.ConditionalExpression, k.BinaryExpression, k.Identifier, k.PropertyAccessExpression,
      k.ElementAccessExpression].includes(value.kind) ||
      (value.kind === k.CallExpression && /\buseCallback$/.test(shortText(mod, (value as Ast.CallExpression).expression)));
  };
  const candidates = inputs.filter((input) => {
    if (input.spread) return false;
    const value = skipOuter(mod, input.expression);
    // (A call's result, `useGet()`: a function where its type is one, asked below only for code out of sight.)
    return isFunctionLiteral(mod, value) || value.kind === k.CallExpression || (value.kind === k.Identifier && mayBeFunction(value));
  });
  // (A call's function literals are not among its inputs: each at its place, up to a spread, after which places are not known.)
  if (isCallLike(mod, node)) {
    for (const [index, argument] of (node.arguments ?? []).entries()) {
      if (argument.kind === k.SpreadElement) break;
      if (isFunctionLiteral(mod, skipOuter(mod, argument))) candidates.push({ index, name: undefined, expression: argument, spread: false });
    }
  }
  const written = isCallLike(mod, node) ? [...(node.arguments ?? [])] : inputs.filter((input) => !input.spread).map((input) => input.expression);
  const within = written.flatMap((expression) => functionsWithin(mod, expression));
  if ((!candidates.length && !within.length) || !codeUnseen(mod, node) || anyStateCall(mod, node)) return;
  // (A context hands its value to the project's own code: said of the context, TACTIQL1160.)
  const tag = isCallLike(mod, node) ? node.arguments?.[0] : node.tagName;
  if (tag && isProvider(mod, tag)) return;
  for (const each of within) {
    if (!candidates.some((input) => same(skipOuter(mod, input.expression), each.expression))) candidates.push({ index: 0, spread: false, ...each });
  }
  const { TypeFlags } = mod.host.backend.sync;
  const context: SinkContext = { node, fn: undefined, entry: undefined };
  const callee = shortText(mod, isCallLike(mod, node) ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
  for (const input of candidates) {
    const value = skipOuter(mod, input.expression);
    if (value.kind === k.CallExpression && !mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, value))).length) continue;
    const fns = isFunctionLiteral(mod, value) || value.kind === k.MethodDeclaration ? [value as FnNode] : followedFunctions(mod, value);
    // (One that returns nothing, `describe('todos', () => { ... })`, hands nothing on.)
    if (!fns?.some((fn) => returnsOf(mod, fn).length)) continue;
    // (As the checker types the function where it stands: a prop's type with the element's type arguments, `(info) => any`.)
    const expected = value.kind === k.MethodDeclaration ? methodExpected(mod, value as Ast.MethodDeclaration)
      : mod.checker.getContextualType(input.expression as Ast.Expression) ?? expectedAt(mod, context, input.index, input.name, input.expression);
    if (!expected) continue;
    // (A place typed any or unknown takes the function, and what it returns, for anything.)
    const returns = expected.flags & (TypeFlags.Any | TypeFlags.Unknown) ? [expected]
      : mod.facts.callSignaturesOf(withoutNullish(mod, expected)).map((signature) => mod.checker.getReturnTypeOfSignature(signature));
    const loose = returns.find((type) => !(type.flags & (TypeFlags.Void | TypeFlags.Undefined | TypeFlags.Never)) && readsAnything(mod, type, 0));
    if (!loose) continue;
    const leaves = (at: Ast.Node, into: Ast.Node[]): Ast.Node[] => {
      const inner = skipOuter(mod, at);
      if (inner.kind === k.ConditionalExpression) {
        leaves((inner as Ast.ConditionalExpression).whenTrue, into);
        leaves((inner as Ast.ConditionalExpression).whenFalse, into);
      } else if (inner.kind === k.BinaryExpression && [k.QuestionQuestionToken, k.BarBarToken, k.AmpersandAmpersandToken]
        .includes((inner as Ast.BinaryExpression).operatorToken.kind)) {
        if ((inner as Ast.BinaryExpression).operatorToken.kind !== k.AmpersandAmpersandToken) leaves((inner as Ast.BinaryExpression).left, into);
        leaves((inner as Ast.BinaryExpression).right, into);
      } else into.push(inner);
      return into;
    };
    const what = input.name !== undefined ? `"${input.name}"` : 'the function';
    for (const fn of fns) {
      // The names the function's parameters bind (`({ index })`, `(todo)`): what it returns of them is what the code it is
      // handed to gave it (lodash's `sortBy(todos, (todo) => todo.author)`), whose reads are that code's call's to follow.
      const own = new Set<string>();
      const bind = (name: Ast.Node): void => {
        if (name.kind === k.Identifier) own.add((name as Ast.Identifier).text);
        else if (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) {
          for (const element of (name as Ast.ObjectBindingPattern).elements) if (element.kind === k.BindingElement && (element as Ast.BindingElement).name) bind((element as Ast.BindingElement).name!);
        }
      };
      for (const parameter of fn.parameters) bind(parameter.name);
      const fromOwn = (leaf: Ast.Node): boolean => {
        const root = rootOf(mod, leaf);
        if (root.kind === k.Identifier) return own.has((root as Ast.Identifier).text);
        if (root.kind !== k.CallExpression) return false;
        const roots = ((root as Ast.CallExpression).arguments ?? []).map((argument) => rootOf(mod, argument)).filter((each) => each.kind === k.Identifier);
        return roots.some((each) => own.has((each as Ast.Identifier).text)) && roots.every((each) => own.has((each as Ast.Identifier).text) || !carriedAt(mod, each).length);
      };
      for (const returned of returnsOf(mod, fn).flatMap((each) => leaves(each, []))) {
        if (fromOwn(returned)) continue;
        const typenames = heldData(mod, typeAt(mod, returned), 0);
        if (!typenames.length || mod.reportedKeys.has(`returned:${keyOf(returned)}`)) continue;
        mod.reportedKeys.add(`returned:${keyOf(returned)}`);
        const text = shortText(mod, returned);
        const fields = [UNSEEN_FIELD];
        const list = mod.facts.isList(withoutNullish(mod, typeAt(mod, returned)));
        const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
        const plain = list ? `${isPlainOperand(mod, returned) ? text : `(${text})`}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} }))`
          : `({ ${fields.map((field) => `${field}: ${text}${mayBeNullish(mod, returned) ? '?.' : '.'}${field}`).join(', ')} })`;
        reportAt(mod, 'error', codes.libraryAny, returned,
          `"${text}" is ${typenames.join(' | ')} data that ${what} returns to "${callee}", whose type for it (${mod.checker.typeToString(loose)}) ` +
            'lets it read any field, and the compiler cannot see which it reads: only the fields the code names are fetched, so a field it ' +
            `reads would be missing at run time. Return the fields it needs as a plain object: ${plain}.${unseenNote(mod, plain, `"${callee}" reads`)}`,
          { recipe: 'return-the-fields' });
      }
    }
  }
}

/** Whether a declared type, possibly null, is a conditional type no type argument has settled. */
function computedType(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  return type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes().some((member) => !!(member.flags & TypeFlags.Conditional))
    : !!(type.flags & TypeFlags.Conditional);
}

/** Whether what the checker expects of an expression where it stands is an open type, or no more than the expression's own. */
function asksForNothing(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const expected = mod.checker.getContextualType(expression as Ast.Expression);
  if (!expected) return true;
  const own = withoutNullish(mod, typeAt(mod, expression));
  const asked = withoutNullish(mod, expected);
  return readsAnything(mod, asked, 0) || asked.id === own.id || mod.checker.typeToString(asked) === mod.checker.typeToString(own);
}

/** Whether a library's declared type lets it read any field of what it is handed (see `libraryReadsAnything`). */
export function readsAnything(mod: ModuleAnalysis, expected: Sync.Type, depth: number): boolean {
  if (depth > 3) return false;
  const { TypeFlags } = mod.host.backend.sync;
  // A type parameter is the library's promise that it does not know the fields (see `libraryKeys`).
  if (expected.flags & TypeFlags.TypeParameter) return false;
  const type = withoutNullish(mod, expected);
  if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true;
  if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => readsAnything(mod, member, depth + 1));
  if (!(type.flags & TypeFlags.Object)) return false;
  if (mod.facts.isList(type)) return listItemTypes(mod, type).some((item) => readsAnything(mod, item, depth + 1));
  if (mod.facts.callSignaturesOf(type).length) return false;
  // `{}`, `Record<string, any>`, `{ [key: string]: unknown }`: an object of any keys.
  if (mod.checker.getIndexInfosOfType(type).some((info) => readsAnything(mod, info.valueType, depth + 1))) return true;
  return !mod.checker.getPropertiesOfType(type).length && !mod.facts.direct(type).length;
}

/**
 * The fields a fix writes in an object to hand to code out of sight in place of the whole, where it cannot see which it
 * reads: the id where the type has one, since such code (analytics, a store) tells the objects apart by it, and
 * `UNSEEN_FIELD`.
 */
export function fieldsToHand(mod: ModuleAnalysis, typenames: readonly string[]): string[] {
  return typenames.every((typename) => mod.schema.field(typename, 'id')) ? ['id', UNSEEN_FIELD] : [UNSEEN_FIELD];
}

/** The sentence after a fix that holds `UNSEEN_FIELD`, saying what to write there; nothing for one that names the fields. */
export function unseenNote(mod: ModuleAnalysis, fix: string, reads = 'it reads'): string {
  return fix.includes(UNSEEN_FIELD) ? ` Write each field ${reads} in place of ${UNSEEN_FIELD}: the compiler cannot see which they are.` : '';
}

/**
 * The value a fix hands in place of `expression`, data of `typenames` itself or an object literal that holds it
 * (`useForm({ defaultValues: { entry: todo } })`): a plain object of `fields` where the data is, the rest as written, so
 * what it prints has the shape of what it replaces (`{ entry: { ... } }`). Undefined for anything else.
 */
export function handedObject(mod: ModuleAnalysis, expression: Ast.Node, typenames: readonly string[], fields: readonly string[], depth = 0): string | undefined {
  const k = mod.kind;
  const value = skipOuter(mod, expression);
  if (mod.facts.carried(withoutNullish(mod, typeAt(mod, value))).length) {
    const text = shortText(mod, value);
    const object = `{ ${plainFields(mod, typenames, isPlainOperand(mod, value) ? text : `(${text})`, fields).join(', ')} }`;
    // (Data that may be null stays null: `todo && { ... }`.)
    return depth && isPlainOperand(mod, value) && mayBeNullish(mod, value) ? `${text} && ${object}` : object;
  }
  if (value.kind !== k.ObjectLiteralExpression || depth > 3) return undefined;
  let found = false;
  const properties = (value as Ast.ObjectLiteralExpression).properties.map((property) => {
    const held = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
      : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name as Ast.Node : undefined;
    const inner = held && carriedAt(mod, held).length ? handedObject(mod, held, typenames, fields, depth + 1) : undefined;
    if (inner === undefined) return shortText(mod, property);
    found = true;
    return `${shortText(mod, (property as Ast.PropertyAssignment).name)}: ${inner}`;
  });
  return found ? `{ ${properties.join(', ')} }` : undefined;
}

/** `unseenNote` within a sentence. */
export function unseenAside(fix: string): string {
  return fix.includes(UNSEEN_FIELD) ? ` (with each field it reads in place of ${UNSEEN_FIELD}, which the compiler cannot see)` : '';
}

/** For `libraryKeys`: a field of the data's type, to show in a message. */
export function keyExample(mod: ModuleAnalysis, typenames: readonly string[]): string {
  const type = mod.schema.schema.getType(typenames[0]!);
  const fields = type && 'getFields' in type ? Object.values((type as { getFields(): Record<string, GraphQLField<unknown, unknown>> }).getFields()) : [];
  const field = fields.find((each) => !each.args.length && !isCompositeType(getNamedType(each.type)) && each.name !== 'id') ?? fields[0];
  return `'${field?.name ?? 'id'}'`;
}

/**
 * For `libraryKeys`: select a path of field names a library reads by key on data of `typenames`. An index after a list
 * (`'author.todos.0.text'`, AG Grid's paths) is its item, whose fields follow. A first name that is no field of the type
 * is none of the data's, or no key at all (the value of lodash's `[key, value]` pair, `find(todos, ['text', 'x'])`):
 * left out. A later one (`'author.bogus'`) reads undefined at run time, whatever is fetched: TACTIQL1013 at the string. A
 * field that takes arguments cannot be read by key: TACTIQL1007. Where `rows` is given (the type of the rows, the path
 * written as one string at a position known to take a key), a name that is no field and is near one is TACTIQL1019. `from`:
 * the data is what the path reaches at that name, past a member the code wrote (`owner` of `{ ...todo, owner: viewer }`).
 */
export function selectPath(mod: ModuleAnalysis, targets: readonly Target[], typenames: readonly string[], path: readonly string[], site: Ast.Node, callee: string,
  read: Ast.Node = site, written: Ast.Node = read, rows?: Sync.Type, from = 0): void {
  let current = targets;
  let types = typenames;
  let list = false;
  for (const [at, name] of path.entries()) {
    if (at < from) continue;
    if (list && /^\d+$/.test(name)) {
      list = false;
      continue;
    }
    const fields = types.map((type) => mod.schema.field(type, name)).filter((field) => !!field);
    if (name === '__typename') {
      selectField(mod, current, types, name, read);
      return;
    }
    // A member the code wrote into a copy of the data (`owner` of `{ ...todo, owner: viewer }`), also in place of a field
    // (`author: { ...todo.author, by: viewer }`): the path goes on through what it is written as.
    const anew = writtenAnew(mod, current, name);
    if (anew && (!fields.length || anew.members || anew.lazy)) selectWritten(mod, anew, path, at + 1, site, callee, read, written);
    if (!fields.length) {
      if (anew) return;
      if (rows) unfieldedKey(mod, types, path, at, written, callee, site, rows);
      else if (at) noFieldKey(mod, types, path, at, written, callee, site);
      return;
    }
    if (fields.some((field) => field!.args.length > 0)) {
      if (mod.reportedKeys.has(`${keyOf(site)}:${name}`)) return;
      mod.reportedKeys.add(`${keyOf(site)}:${name}`);
      reportAt(mod, 'error', codes.slotNotTraceable, site,
        `"${callee}" reads "${path.slice(0, at + 1).join('.')}" of "${shortText(mod, site)}" by key, and "${name}" takes arguments, which a read by ` +
          'key does not pass. Read the field before the call and hand the library what it needs.',
        { recipe: 'type-with-fields' });
      return;
    }
    current = selectField(mod, current, types, name, read);
    list = isListType(getNullableType(fields[0]!.type));
    const named = mod.schema.compositeFieldType(fields[0]!);
    if (!named) return;
    types = mod.schema.possibleTypes(named);
  }
}

/** (The rest of a path a library reads by key, from `at` on, of a value the code wrote into the data: see `selectPath`.) */
export function selectWritten(mod: ModuleAnalysis, value: Value, path: readonly string[], at: number, site: Ast.Node, callee: string, read: Ast.Node, written: Ast.Node): void {
  while (at < path.length && /^\d+$/.test(path[at]!)) at++;
  if (at === path.length) return;
  if (value.targets.length) {
    const typenames = [...new Set(value.targets.flatMap((target) => mod.schema.possibleTypes(target.set.type)))].sort();
    selectPath(mod, value.targets, typenames, path, site, callee, read, written, undefined, at);
    return;
  }
  const why = value.why;
  if (!why) {
    const member = memberOf(mod, value, path[at]!, read, undefined);
    if (member !== value) selectWritten(mod, member, path, at + 1, site, callee, read, written);
    return;
  }
  const once = `${keyOf(written)}:${path.join('.')}`;
  if (why === REPORTED || mod.reportedKeys.has(once)) return;
  mod.reportedKeys.add(once);
  reportAt(mod, 'error', codes.libraryAny, written,
    `Cannot tell which field "${callee}" reads by "${path.join('.')}" on "${shortText(mod, site)}": "${path.slice(0, at).join('.')}" is data the code ` +
      `put there, and ${why}, so the field would not be fetched and would be missing at run time. Read it before the call and hand the library ` +
      'a plain object of the fields it needs.',
    { recipe: 'hand-the-fields' });
}

/**
 * A name, `path[at]`, written in `written` at a position known to take a key of the rows (see `libraryKeys`'
 * `certainKeys`), that is no field of `types`: TACTIQL1019 where a field is near it (`misspeltKey`); nothing where the
 * rows' own type has it or a name as near (`texts` of `Todo & { texts: number }`: the code's), or may have any (`any`);
 * else TACTIQL1013, as a later name of a path that is no field: the library reads undefined there.
 */
export function unfieldedKey(mod: ModuleAnalysis, types: readonly string[], path: readonly string[], at: number, written: Ast.Node, callee: string, site: Ast.Node, rows: Sync.Type): void {
  if (misspeltKey(mod, types, path, at, written, callee, site, rows)) return;
  const name = path[at]!;
  const own = /^\d+$/.test(name) ? undefined : rowsNames(mod, rows, path.slice(0, at));
  if (!own || own.includes(name)) return;
  // (Near none of the fields, as `misspeltKey` found: one near here is a name of the rows' own.)
  if (nearestNames(name, [...byKeyFields(mod, types).keys(), ...own]).length) return;
  noFieldKey(mod, types, path, at, written, callee, site);
}

/** TACTIQL1013: a library reads `path` by key, and `path[at]` is no field of `types`, so it reads undefined at run time. */
function noFieldKey(mod: ModuleAnalysis, types: readonly string[], path: readonly string[], at: number, written: Ast.Node, callee: string, site: Ast.Node): void {
  if (mod.reportedKeys.has(`${keyOf(written)}:${path.join('.')}`)) return;
  mod.reportedKeys.add(`${keyOf(written)}:${path.join('.')}`);
  reportAt(mod, 'error', codes.computedKey, written,
    `"${callee}" reads "${path.join('.')}" of "${shortText(mod, site)}" by key, and "${path[at]}" is no field of ${types.join(' or ')}: ` +
      `it reads undefined at run time. Name a field of ${types.join(' or ')} there (for example ${keyExample(mod, types)}).`,
    { recipe: 'type-key' });
}

/**
 * TACTIQL1019: `path[at]`, written in `written` where a key of the rows goes (see `libraryKeys`' `certainKeys`), names no
 * field of `types`, and a field of theirs is near it (`nearestNames`): the library reads undefined there, and the field it
 * is near is most likely the one meant. Not where the rows' own type has a property by that name (`texts` of `Todo & {
 * texts: number }`: a name the code gave them), or one as near (see `misspeltNear`). The fix, where one field is nearest and the string is written in this module as it reads,
 * writes that field in its place, the rest of the path kept; it is a suggestion. True when said.
 */
function misspeltKey(mod: ModuleAnalysis, types: readonly string[], path: readonly string[], at: number, written: Ast.Node, callee: string, site: Ast.Node, rows: Sync.Type): boolean {
  const name = path[at]!;
  const near = misspeltNear(mod, types, path, at, rows);
  if (!near) return false;
  const { owners, nearest } = near;
  const once = `misspelt:${keyOf(written)}:${path.slice(0, at + 1).join('.')}`;
  if (mod.reportedKeys.has(once)) return true;
  mod.reportedKeys.add(once);
  const whose = (field: string) => `"${field}" of ${owners.get(field)!.join(' and ')}`;
  const replaced = (field: string) => [...path.slice(0, at), field, ...path.slice(at + 1)].join('.');
  const string = skipOuter(mod, written);
  const raw = (string.kind === mod.kind.StringLiteral || string.kind === mod.kind.NoSubstitutionTemplateLiteral) && string.getSourceFile().fileName === mod.file
    ? mod.sourceFile.text.slice(string.getStart(mod.sourceFile) + 1, string.end - 1) : undefined;
  const fix = nearest.length === 1 && raw === path.join('.') ? (() => {
    const start = string.getStart(mod.sourceFile) + 1 + path.slice(0, at).reduce((sum, each) => sum + each.length + 1, 0);
    return { description: `Write '${replaced(nearest[0]!)}'`, suggested: true, edits: [{ file: mod.file, start, end: start + name.length, text: nearest[0]! }] };
  })() : undefined;
  reportAt(mod, 'error', codes.misspeltField, written,
    `"${callee}" reads "${path.join('.')}" of "${shortText(mod, site)}" by key, and "${name}" names no field of ${types.join(' or ')}, so nothing ` +
      'is fetched for it and it reads undefined at run time. ' +
      (nearest.length === 1
        ? `It is most likely a misspelling of ${whose(nearest[0]!)}: write '${replaced(nearest[0]!)}'.`
        : `It is as near to ${nearest.map(whose).join(' as to ')}: write the one meant (${nearest.map((field) => `'${replaced(field)}'`).join(' or ')}).`),
    { recipe: 'nearest-field', ...(fix ? { fix } : {}) });
  return true;
}

/**
 * For `misspeltKey`: the fields of `types` that `path[at]`, no field of theirs, is near, with the types that have each.
 * Undefined where none is, or where the name is the rows' own or as near to one of theirs that is no field (`texts` of
 * `Todo & { texts: number }`): the code's, not a misspelling.
 */
export function misspeltNear(mod: ModuleAnalysis, types: readonly string[], path: readonly string[], at: number, rows: Sync.Type): { owners: Map<string, string[]>; nearest: string[] } | undefined {
  const name = path[at]!;
  // (A text with anything else in it is a template or a sentence, i18n's `'{text} left'`, not a field's name written wrong.)
  const own = !/^[\w$-]+$/.test(name) || /^\d+$/.test(name) ? undefined : rowsNames(mod, rows, path.slice(0, at));
  if (!own || own.includes(name)) return undefined;
  const owners = byKeyFields(mod, types);
  const nearest = nearestNames(name, [...owners.keys(), ...own]);
  return nearest.length && nearest.every((each) => owners.has(each)) ? { owners, nearest } : undefined;
}

/** The fields of `types` a library can read by key (no arguments), each with the types that have it. */
function byKeyFields(mod: ModuleAnalysis, types: readonly string[]): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const type of types) {
    const named = mod.schema.schema.getType(type);
    const fields = named && 'getFields' in named ? Object.values((named as { getFields(): Record<string, GraphQLField<unknown, unknown>> }).getFields()) : [];
    for (const field of fields) if (!field.args.length) owners.set(field.name, [...owners.get(field.name) ?? [], type]);
  }
  return owners;
}

