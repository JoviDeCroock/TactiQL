/**
 * Whether a module hands on a function that returns query data. A module without a type of the schema may then hold it, and read
 * what it returns: a check leaves out none (see `checkModules`).
 */
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import type { FnNode } from '../analysis-types.ts';
import type { Returned } from '../analysis-results.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { nameNodeOf, prefetchSymbols, prefetchTypes, symbolAt, typeAt } from '../checker-access.ts';
import { tactiqlPackageOf } from '../../shared/own-packages.ts';
import { isExternalPath } from '../builtins.ts';
import { usesOf } from '../argument-sites.ts';
import { calleeMember, isFnNode, isFunctionBoundary, isFunctionLiteral, isWrapper, skipOuter } from '../syntax-helpers.ts';
import { unionMembers } from '../packages/row-types.ts';
import { withoutNullish } from './expected-types.ts';
import { madeByGeneric, returnedTypes } from './function-origins.ts';
import { typeHolds } from '../returns/summaries.ts';
import { spreadMayHold } from '../resolution/written-objects.ts';

/** The methods of lists and promises, and React's hooks, that run the function they are handed there and keep it nowhere. */
const RUN_THERE = new Set(['map', 'forEach', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'some', 'every', 'reduce', 'reduceRight', 'sort', 'toSorted', 'flatMap', 'from', 'then', 'catch', 'finally', 'useMemo', 'useEffect', 'useLayoutEffect', 'useState']);

/** Whether what a function returns has data of its own in it, not only what its caller passed, or may have some the compiler lost. */
function givesData(item: Returned): boolean {
  if (item.kind === 'object') return [...item.members.values()].some((member) => member.some(givesData));
  return item.kind === 'function' ? item.returns.some(givesData) : item.kind !== 'slot';
}

const isGetter = (mod: ModuleAnalysis, fn: FnNode): boolean => !!fn.body && mod.host.summaryFor(fn).some(givesData);

/** Whether a value is a function that returns schema data by its type: a generator, one another function made (`constant(todo)`, `new Box(todo).get`). */
const returnsData = (mod: ModuleAnalysis, value: Ast.Node): boolean => returnedTypes(mod, value, []).some((type) => mod.facts.carried(type).length > 0 || typeHolds(mod, type));

/**
 * Whether the module hands a function that returns query data to anything but a call of it: an argument, a prop, a member, a
 * variable, a method of a class or an object, whatever takes it then. `clean`: the project has no error so far. Then no data
 * is typed `any` (that is one, TACTIQL1160), and an object that is only open for what is spread into it of that type
 * (`{ ...jest.requireActual('./api'), showToast: jest.fn() }`) has none.
 */
export function handsOnGetter(mod: ModuleAnalysis, clean: boolean): boolean {
  const k = mod.kind;
  const names: Ast.Node[] = [];
  const values: Ast.Node[] = [];
  const gives = (fn: FnNode) => ((fn as Ast.FunctionDeclaration).asteriskToken ? returnsData(mod, fn) : isGetter(mod, fn) && !(clean && onlySpreadsAny(mod, fn)));
  const visit = (node: Ast.Node): boolean => {
    // (A method, or an accessor, goes where its object or an instance of its class goes.)
    if (node.kind === k.MethodDeclaration || node.kind === k.GetAccessor) {
      if (gives(node as FnNode)) return true;
    } else if (isFunctionLiteral(mod, node)) {
      if (isHandedOn(mod, node) && gives(node) && !staysInside(mod, node)) return true;
    } else if (node.kind === k.Identifier ? isValue(mod, node) : node.kind === k.PropertyAccessExpression) {
      // (`getters.one` of `import * as getters`, as `one` by itself.)
      if (isHandedOn(mod, node)) names.push(nameNodeOf(mod, node) ?? node);
    } else if (node.kind === k.CallExpression) {
      const loaded = loadedModule(mod, node as Ast.CallExpression);
      if (loaded) names.push(loaded);
      else if (isHandedOn(mod, node)) values.push(node);
    }
    return !!node.forEachChild((child) => visit(child) || undefined);
  };
  if (visit(mod.sourceFile)) return true;
  prefetchSymbols(mod, names, true);
  if (names.some((name) => {
    const fn = functionNamed(mod, name);
    return (fn ? gives(fn) : exportedBy(mod, name).some(gives)) && !staysInside(mod, valueNamed(mod, name));
  })) return true;
  // (What a function another one made returns is known by its type alone.)
  for (const name of names) {
    const fn = name.kind === k.Identifier ? functionNamed(mod, name) : undefined;
    if (name.kind === k.Identifier && (!fn || madeByGeneric(mod, fn))) values.push(valueNamed(mod, name));
  }
  prefetchTypes(mod, values);
  return values.some((value) => returnsData(mod, value) && !staysInside(mod, value));
}

/**
 * The module a call loads as a value, by the text that names it: `import('./getters')`, `require('./getters')`. Not where React
 * takes a component from it (`lazy(() => import('./Page'))`).
 */
function loadedModule(mod: ModuleAnalysis, call: Ast.CallExpression): Ast.Node | undefined {
  const k = mod.kind;
  const { expression, arguments: given } = call;
  if (given[0]?.kind !== k.StringLiteral || (expression.kind !== k.ImportKeyword && !(expression.kind === k.Identifier && (expression as Ast.Identifier).text === 'require'))) return undefined;
  const load = call.parent?.kind === k.ArrowFunction ? call.parent.parent : undefined;
  const taker = load?.kind === k.CallExpression ? nameNodeOf(mod, (load as Ast.CallExpression).expression) : undefined;
  const handle = taker && (taker as Ast.Identifier).text === 'lazy' ? handleOf(mod, taker) : undefined;
  return handle && isExternalPath(handle.path) ? undefined : given[0];
}

/** The functions a module exports, where a name is one for the whole module (`import * as getters`), or the text that loads it is. */
function exportedBy(mod: ModuleAnalysis, name: Ast.Node, depth = 0): FnNode[] {
  let symbol = symbolAt(mod, name);
  if (symbol && symbol.flags & mod.host.backend.sync.SymbolFlags.Alias) symbol = mod.facts.aliased(symbol);
  // (`const all = getters`.)
  const written = symbol && depth < 4 && name.kind === mod.kind.Identifier ? declaredAs(mod, symbol) : undefined;
  if (written?.kind === mod.kind.Identifier) return exportedBy(mod, written, depth + 1);
  if (!symbol || !(symbol.flags & mod.host.backend.sync.SymbolFlags.ValueModule) || symbol.declarations.some(({ path }) => isExternalPath(path))) return [];
  return mod.checker.getExportsOfModule(symbol).flatMap((each) => functionOfSymbol(mod, each) ?? []);
}

/** Whether all a function may return of data is what is spread into an object it makes, and that is typed `any`. */
function onlySpreadsAny(mod: ModuleAnalysis, fn: FnNode): boolean {
  const open = (item: Returned): boolean => (item.kind === 'object' ? [...item.members.values()].every((member) => member.every(open))
    : item.kind === 'function' ? item.returns.every(open) : item.kind === 'slot' || (item.kind === 'opaque' && !!item.open));
  if (!mod.host.summaryFor(fn).every(open)) return false;
  const spreads: Ast.Expression[] = [];
  const visit = (node: Ast.Node): void => {
    if (node.kind === mod.kind.SpreadAssignment) spreads.push((node as Ast.SpreadAssignment).expression);
    node.forEachChild(visit);
  };
  visit(fn);
  return spreads.every((spread) => !!(typeAt(mod, spread).flags & mod.host.backend.sync.TypeFlags.Any) || !spreadMayHold(mod, spread));
}

/** The value a name is the last part of (`one` of `getters.one`). */
const valueNamed = (mod: ModuleAnalysis, name: Ast.Node): Ast.Node =>
  name.parent?.kind === mod.kind.PropertyAccessExpression && (name.parent as Ast.PropertyAccessExpression).name === name ? name.parent : name;

/** React's hooks that compare what the list after their function holds, and do nothing else with it. */
const COMPARES = new Set(['useCallback', 'useMemo', 'useEffect', 'useLayoutEffect', 'useInsertionEffect', 'useImperativeHandle']);

/**
 * Whether a function that goes somewhere, or its name, goes to no module that is left out, for sure: to a handler of an
 * element of the page (`<button onClick={() => save()}>`, whose result React drops); to the list a hook compares; or to who
 * calls the function around it, which are modules that import this one, and each of them only calls it (`resultCalled`).
 */
function staysInside(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const outer = (each: Ast.Node): Ast.Node => (each.parent && isWrapper(mod, each.parent) ? outer(each.parent) : each);
  let value = outer(node);
  if (value.parent?.kind === k.JsxExpression) return isPageHandler(mod, value.parent);
  if (value.parent?.kind === k.ArrayLiteralExpression && isCompared(mod, value.parent)) return true;
  // One level: `return { save }`, `return [save]`.
  if (value.parent?.kind === k.ArrayLiteralExpression) value = outer(value.parent);
  else if (value.parent?.kind === k.ShorthandPropertyAssignment || value.parent?.kind === k.PropertyAssignment) value = outer(value.parent.parent!);
  const { parent } = value;
  let fn: Ast.Node | undefined = parent;
  if (parent?.kind === k.ReturnStatement) while (fn && !isFunctionBoundary(mod, fn)) fn = fn.parent;
  else if (parent?.kind !== k.ArrowFunction) return false;
  return !!fn && isFnNode(mod, fn) && mod.host.resultCalled(fn);
}

/** Whether an attribute's value is a handler of an element of the page: `onClick` of a `button`, not of a component or a custom element. */
function isPageHandler(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const attribute = expression.parent;
  if (attribute?.kind !== mod.kind.JsxAttribute) return false;
  const { name } = attribute as Ast.JsxAttribute;
  const { tagName } = attribute.parent!.parent as Ast.JsxOpeningElement;
  return name.kind === mod.kind.Identifier && /^on[A-Z]/.test((name as Ast.Identifier).text) &&
    tagName.kind === mod.kind.Identifier && /^[a-z][a-z0-9]*$/.test((tagName as Ast.Identifier).text);
}

/** Whether a list is the one a hook of React compares (`useCallback(run, [save])`). */
function isCompared(mod: ModuleAnalysis, list: Ast.Node): boolean {
  const call = list.parent as Ast.CallExpression | undefined;
  if (call?.kind !== mod.kind.CallExpression || call.arguments.length < 2 || call.arguments[call.arguments.length - 1] !== list) return false;
  const name = nameNodeOf(mod, call.expression);
  const handle = name && COMPARES.has((name as Ast.Identifier).text) ? handleOf(mod, name) : undefined;
  return !!handle && isExternalPath(handle.path);
}

/**
 * Whether what a call of the project's function returns is only called, or a member of it is: `useSave().save(input)`, or by the
 * names a `const` gives it (`const { save } = useSave()`), each use of which is a call. For `Compiler.resultCalled`.
 */
export function resultCalled(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  const k = mod.kind;
  const { parent } = call;
  const isCallee = (node: Ast.Node): boolean => node.parent?.kind === k.CallExpression && (node.parent as Ast.CallExpression).expression === node;
  // (A member the project declares: `forEach`, `at` or `values` of a list or a Map hand out what it holds.)
  const memberCalled = (node: Ast.Node): boolean => {
    if (node.parent?.kind !== k.PropertyAccessExpression || (node.parent as Ast.PropertyAccessExpression).expression !== node || !isCallee(node.parent)) return false;
    const handle = handleOf(mod, (node.parent as Ast.PropertyAccessExpression).name);
    return !!handle && !isExternalPath(handle.path);
  };
  const compared = (node: Ast.Node): boolean => node.parent?.kind === k.ArrayLiteralExpression && isCompared(mod, node.parent);
  if (parent?.kind === k.ExpressionStatement || isCallee(call) || memberCalled(call)) return true;
  // (A `const` of the module's own, which another module may import, is not looked into.)
  if (parent?.kind !== k.VariableDeclaration || !isConst(mod, parent) || parent.parent!.parent!.parent!.kind === k.SourceFile) return false;
  const { name } = parent as Ast.VariableDeclaration;
  if (name.kind === k.Identifier) return usesOf(mod, name as Ast.Identifier).every((use) => isCallee(use) || memberCalled(use) || compared(use));
  return (name as Ast.ObjectBindingPattern).elements.every((element) => element.kind !== k.BindingElement || (!element.dotDotDotToken && !element.initializer &&
    element.name?.kind === k.Identifier && usesOf(mod, element.name as Ast.Identifier).every((use) => isCallee(use) || compared(use))));
}

/** Whether a function, or its name, goes anywhere but into its own call, a `const` of its own, a call of TactiQL's, or what runs it there. */
function isHandedOn(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  let value = node;
  while (value.parent && isWrapper(mod, value.parent)) value = value.parent;
  const { parent } = value;
  if (!parent || parent.kind === k.ExpressionStatement || parent.kind === k.ExportAssignment || parent.kind === k.TypeOfExpression) return false;
  // (What the name of a `const` goes to is asked of the name.)
  if (parent.kind === k.VariableDeclaration) return !isConst(mod, parent) || (parent as Ast.VariableDeclaration).name.kind !== k.Identifier;
  // `useTodos.mockReturnValue([])`: a member of the function, not the function.
  if (parent.kind === k.PropertyAccessExpression) return (parent as Ast.PropertyAccessExpression).name.text === 'bind';
  if (parent.kind !== k.CallExpression) return true;
  const call = parent as Ast.CallExpression;
  if (call.expression === value) return false;
  const run = calleeMember(mod, call.expression)?.name ?? nameNodeOf(mod, call.expression);
  const name = typeof run === 'string' ? run : (run as Ast.Identifier | undefined)?.text;
  const called = nameNodeOf(mod, call.expression);
  const handle = called && handleOf(mod, called);
  if (!handle || !isExternalPath(handle.path)) return handle?.path !== mod.host.generatedPath;
  return !(!!tactiqlPackageOf(handle.path) || (name !== undefined && RUN_THERE.has(name)));
}

/** Whether a value of a type may be a function of the project: one it declares the type of, or says nothing of. */
function mayBeGetter(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  return unionMembers(mod, [withoutNullish(mod, type)]).some((each) => {
    if (saysNothing(mod, each)) return true;
    if (!(each.flags & (TypeFlags.Object | TypeFlags.Intersection))) return false;
    // (`Function` has no signature to say what it returns.)
    if (each.getSymbol()?.name === 'Function') return true;
    // (Of a library's type, `Dispatch<Action>`, one that returns nothing but a value no data is lost in.)
    return mod.facts.callSignaturesOf(each).some((signature) => !fromLibrary(signature) ||
      unionMembers(mod, [mod.checker.getReturnTypeOfSignature(signature)]).some((returns) => saysNothing(mod, returns) || !!(returns.flags & TypeFlags.Object)));
  });
}

/** Whether a type's signature is written in a library. (One the checker makes has no declaration.) */
const fromLibrary = ({ declaration }: Sync.Signature): boolean => !!declaration && isExternalPath(declaration.path);

const saysNothing = (mod: ModuleAnalysis, type: Sync.Type): boolean => {
  const { TypeFlags } = mod.host.backend.sync;
  return !!(type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.Instantiable));
};

/** Whether an identifier is a value the module reads, and not the name of a declaration, a member, a label or a type. (A tag's: React runs that, and reads nothing of what it gives.) */
function isValue(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const { parent } = node;
  if (!parent) return false;
  if ((parent as { name?: Ast.Node }).name === node && parent.kind !== k.ShorthandPropertyAssignment) return false;
  if ((parent as { propertyName?: Ast.Node }).propertyName === node) return false;
  return ![k.TypeReference, k.QualifiedName, k.ImportSpecifier, k.ImportClause, k.NamespaceImport, k.ExportSpecifier, k.TypeQuery, k.TypePredicate, k.JsxClosingElement, k.JsxOpeningElement, k.JsxSelfClosingElement, k.ExpressionWithTypeArguments, k.LabeledStatement, k.BreakStatement, k.ContinueStatement].includes(parent.kind);
}

const isConst = (mod: ModuleAnalysis, declaration: Ast.Node): boolean => !!(declaration.parent!.flags & mod.host.backend.ast.NodeFlags.Const);

const handleOf = (mod: ModuleAnalysis, name: Ast.Node): Sync.NodeHandle | undefined => handleFor(mod, symbolAt(mod, name));

function handleFor(mod: ModuleAnalysis, named: Sync.Symbol | undefined): Sync.NodeHandle | undefined {
  let symbol = named;
  if (symbol && symbol.flags & mod.host.backend.sync.SymbolFlags.Alias) symbol = mod.facts.aliased(symbol);
  return symbol?.valueDeclaration ?? symbol?.declarations[0];
}

/** The function of the project a name is of: a declaration, or what a `const` or a member is written with. */
const declaredFunction = (mod: ModuleAnalysis, name: Ast.Node): FnNode | undefined => functionOfSymbol(mod, symbolAt(mod, name));

function functionOfSymbol(mod: ModuleAnalysis, symbol: Sync.Symbol | undefined): FnNode | undefined {
  const k = mod.kind;
  const written = declaredAs(mod, symbol);
  if (!written) return undefined;
  if (written.kind === k.FunctionDeclaration || written.kind === k.MethodDeclaration || isFunctionLiteral(mod, written)) return written as FnNode;
  return undefined;
}

/** `declaredFunction`, also by another name (`const mocked = useTodos as Mock`), and what a call of TactiQL's makes of it (`const todos = defineQuery((query) => ...)`). */
function functionNamed(mod: ModuleAnalysis, name: Ast.Node, depth = 0): FnNode | undefined {
  const fn = declaredFunction(mod, name);
  const written = fn || depth > 4 ? undefined : declaredAs(mod, symbolAt(mod, name));
  if (!written) return fn;
  const next = (each: Ast.Node) => (isFunctionLiteral(mod, each) ? each : each.kind === mod.kind.Identifier ? functionNamed(mod, each, depth + 1) : undefined);
  if (written.kind !== mod.kind.CallExpression) return next(written);
  // (`const feed = startPages(...)` is no function.)
  if (!mayBeGetter(mod, typeAt(mod, name))) return undefined;
  for (const each of (written as Ast.CallExpression).arguments) {
    const given = next(skipOuter(mod, each));
    if (given) return given;
  }
  return undefined;
}

/** What a symbol is declared as: a function, or the value a `const` or a member is written with. */
function declaredAs(mod: ModuleAnalysis, symbol: Sync.Symbol | undefined): Ast.Node | undefined {
  const k = mod.kind;
  const handle = handleFor(mod, symbol);
  if (!handle || isExternalPath(handle.path) || ![k.FunctionDeclaration, k.VariableDeclaration, k.PropertyAssignment, k.MethodDeclaration].includes(handle.kind)) return undefined;
  const declared = handle.resolve();
  if (!declared) return undefined;
  if (declared.kind === k.FunctionDeclaration) return declared;
  if (declared.kind === k.MethodDeclaration) return declared.parent?.kind === k.ObjectLiteralExpression ? declared : undefined;
  const { initializer } = declared as Ast.VariableDeclaration | Ast.PropertyAssignment;
  return initializer && !(declared.kind === k.VariableDeclaration && !isConst(mod, declared)) ? skipOuter(mod, initializer) : undefined;
}
