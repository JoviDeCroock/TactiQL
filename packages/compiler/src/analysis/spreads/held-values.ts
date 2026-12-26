/**
 * The values a member, an entry or an item may hold: object and list literals, what a function returns or yields, Map
 * entries, refs and bindings.
 */
import type { FnNode, PropertyValues } from '../analysis-types.ts';
import { ELEMENT, SAME_ELEMENTS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath, MAP_READS } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isFunctionBoundary, isFunctionLiteral, isWrapper, skipOuter } from '../syntax-helpers.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { computedNames } from '../places/passed-arguments.ts';
import { returnedExpressions, spreadItems } from './returned-items.ts';
import { isNullish } from '../contexts/context-readers.ts';
import { classMember, classesOf } from '../places/called-classes.ts';
import { writtenMembers } from '../callbacks/member-writes.ts';
import { bindingSource, paramPathOf, valuesAlong } from '../callbacks/parameter-paths.ts';
import { declarationOf, symbolAt, symbolReferences, typeAt } from '../checker-access.ts';
import { importedRegistry, pickedValues } from './picked-values.ts';
import { namesOf } from './variable-names.ts';
import { memberWrittenElsewhere } from './written-members.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { functionFromDeclaration, isExternalCall } from './actions.ts';
import { isConstName } from '../bindings/assignments.ts';
import { patternSources, writtenAt, writtenOut } from '../written-places.ts';
import { assignedWrite, mutatedList } from './list-writes.ts';
import { exportedAs } from '../ambient-values.ts';
import { calleeBodies } from '../fragment-arguments.ts';
import { isListValue } from '../resolution/member-types.ts';
import { isLoose } from '../packages/selected-types.ts';
import { foreignText } from '../places/storage.ts';
import { keysOf } from '../resolution/read-keys.ts';
import { callAround } from '../packages/sinks.ts';
import { hookName } from '../returns/settled-bindings.ts';
import { isDependencyList } from '../bindings/held-state.ts';
import { returnedLeaves } from '../callbacks/returned-functions.ts';

export function jsxAttributes(mod: ModuleAnalysis, node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): Map<string, Ast.Node> {
  const k = mod.kind;
  const out = new Map<string, Ast.Node>();
  for (const attribute of node.attributes.properties) {
    if (attribute.kind !== k.JsxAttribute) continue;
    const { name, initializer } = attribute as Ast.JsxAttribute;
    if (name.kind !== k.Identifier || !initializer || initializer.kind !== k.JsxExpression) continue;
    const expression = (initializer as Ast.JsxExpression).expression;
    if (expression) out.set((name as Ast.Identifier).text, expression);
  }
  return out;
}

/** Expressions written as children of a JSX element: together they are its `children` prop. */
export function jsxChildren(mod: ModuleAnalysis, node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): Ast.Node[] {
  const k = mod.kind;
  if (node.kind !== k.JsxOpeningElement) return [];
  const out: Ast.Node[] = [];
  for (const child of (node.parent as Ast.JsxElement).children) {
    if (child.kind !== k.JsxExpression) continue;
    const expression = (child as Ast.JsxExpression).expression;
    if (expression) out.push(expression);
  }
  return out;
}

/**
 * What property `name` of an object may hold, as far as the object is written out in
 * this module: in a literal, the last thing that defines it (a property, a shorthand,
 * a method, what a getter returns, a key the checker types as that literal, a spread
 * of another such object), through `const` bindings, both branches of a conditional
 * and the objects a visible function of this module returns. `params`: the part of a parameter it is. `unknown`: something the
 * compiler cannot see into that may define it. `definite`: it surely defines it, so a
 * spread of it replaces what came before.
 */
export function propertyValues(mod: ModuleAnalysis, expression: Ast.Node, name: string, depth = 0, binding?: Ast.Node): PropertyValues {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
  const merge = (a: PropertyValues, b: PropertyValues, definite: boolean): PropertyValues =>
    ({ values: [...a.values, ...b.values], params: [...a.params, ...b.params], unknown: a.unknown ?? b.unknown, definite });
  if (depth > 8) return { ...none, unknown: node };
  if (name === ELEMENT) return elementValues(mod, node, depth);
  if (node.kind === k.ObjectLiteralExpression) {
    let state = none;
    for (const property of (node as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) {
        const inner = propertyValues(mod, (property as Ast.SpreadAssignment).expression, name, depth + 1);
        if (inner.definite) state = inner;
        else if (inner.values.length || inner.params.length || inner.unknown) state = merge(state, inner, state.definite);
        continue;
      }
      const key = (property as Ast.PropertyAssignment).name;
      let names = nameOfProperty(mod, key) === undefined ? undefined : [nameOfProperty(mod, key)!];
      if (!names && key?.kind === k.ComputedPropertyName) names = computedNames(mod, (key as Ast.ComputedPropertyName).expression);
      if (names && !names.includes(name)) continue;
      if (!names || names.length > 1) {
        // `{ [key]: f }`: may be this property, or another.
        state = merge(state, { ...none, unknown: key ?? property }, state.definite);
        continue;
      }
      if (property.kind === k.PropertyAssignment) state = { ...none, values: [(property as Ast.PropertyAssignment).initializer], definite: true };
      else if (property.kind === k.ShorthandPropertyAssignment) state = { ...none, values: [(property as Ast.ShorthandPropertyAssignment).name], definite: true };
      else if (property.kind === k.MethodDeclaration) state = { ...none, values: [property], definite: true };
      else if (property.kind === k.GetAccessor) {
        const returned = returnedExpressions(mod, property as Ast.GetAccessorDeclaration);
        state = returned ? { ...none, values: returned, definite: true } : { ...none, unknown: property, definite: true };
      }
    }
    return state;
  }
  if (node.kind === k.ConditionalExpression) {
    const conditional = node as Ast.ConditionalExpression;
    const a = propertyValues(mod, conditional.whenTrue, name, depth + 1);
    const b = propertyValues(mod, conditional.whenFalse, name, depth + 1);
    return merge(a, b, a.definite && b.definite);
  }
  if (node.kind === k.BinaryExpression) {
    // `(long && Long) || Short`: either side; of `&&`, the right one (the left one is empty where it is the value).
    const { left, right, operatorToken } = node as Ast.BinaryExpression;
    if (operatorToken.kind === k.CommaToken) return propertyValues(mod, right, name, depth + 1);
    // (Spread, `...(flag && { cell })`, it may write nothing.)
    if (operatorToken.kind === k.AmpersandAmpersandToken) return { ...propertyValues(mod, right, name, depth + 1), definite: false };
    if (operatorToken.kind === k.BarBarToken || operatorToken.kind === k.QuestionQuestionToken) {
      const a = isNullish(mod, left) ? none : propertyValues(mod, left, name, depth + 1);
      const b = propertyValues(mod, right, name, depth + 1);
      return merge(a, b, b.definite && (a.definite || isNullish(mod, left)));
    }
  }
  if (node.kind === k.NewExpression) {
    // `new Circle()`: the member of that name of the class, or of the nearest class of the project it extends,
    // and what the project writes there afterwards (`r.render = f`, `Circle.prototype.render = f`, a prototype set).
    const classes = classesOf(mod, skipOuter(mod, (node as Ast.NewExpression).expression));
    const found = classMember(mod, classes, name);
    if (found) {
      // `render = (todo) => ...`: a field each instance holds itself, which nothing written onto a prototype reaches.
      const own = found !== 'unknown' && !Array.isArray(found) && (found as Ast.Node).parent?.kind === k.PropertyDeclaration;
      const written = writtenMembers(mod, node as Ast.NewExpression, name, depth, binding, own);
      if (found === 'unknown') return { ...none, unknown: node };
      // A constructor (including one reached through super) can replace the instance.
      // Its methods need not be the ones the class declares.
      let unknown = written.unknown;
      for (const cls of classes) {
        unknown ??= cls.members.find((member) => member.kind === k.Constructor &&
          returnedExpressions(mod, member as Ast.ConstructorDeclaration)?.some((expression) => skipOuter(mod, expression).kind !== k.ThisKeyword));
      }
      return { ...none, values: [...(Array.isArray(found) ? found : [found as Ast.Node]), ...written.values], unknown, definite: !written.values.length && !unknown };
    }
  }
  if (node.kind === k.CallExpression) {
    // `Object.assign({ n: 1 }, { render })`: the last of the objects merged that has it.
    const assign = calleeMember(mod, (node as Ast.CallExpression).expression);
    if (assign?.name === 'assign' && isGlobalObject(mod, assign.receiver, 'Object')) {
      let state: PropertyValues = none;
      for (const arg of [...(node as Ast.CallExpression).arguments].reverse()) {
        if (arg.kind === k.SpreadElement) return { ...none, unknown: node };
        const inner = propertyValues(mod, arg, name, depth + 1);
        state = merge(state, inner, inner.definite);
        if (inner.definite) return state;
      }
      return state;
    }
    // `makeOptions()`, `columnsOf()` of another module: what the objects the function returns hold.
    const held = returnedHolds(mod, node as Ast.CallExpression, name, depth);
    if (held) return held;
  }
  const param = paramPathOf(mod, node);
  if (param) return { ...none, params: [{ ...param, path: [...param.path, name] }] };
  // `instances.shared` of `import * as instances`: the `const` of that module it names.
  if (node.kind === k.PropertyAccessExpression && isNamespaceImport(mod, skipOuter(mod, (node as Ast.PropertyAccessExpression).expression))) {
    const foreign = foreignHeld(mod, declarationOf(mod, (node as Ast.PropertyAccessExpression).name), node, name, depth);
    if (foreign) return foreign;
  }
  // A module itself (`Short` of `import * as Short`, one of `long ? Long : Short`): the function it exports under that name.
  const exported = moduleFunction(mod, node, name);
  if (exported) return { ...none, values: [exported], definite: true };
  if (node.kind === k.Identifier) {
    const declaration = declarationOf(mod, node);
    if (declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === mod.file) {
      const held = heldValues(mod, declaration as Ast.VariableDeclaration, name, depth);
      if (held) return held.unknown && same(held.unknown, (declaration as Ast.VariableDeclaration).name) ? { ...held, unknown: node } : held;
    }
    const foreign = foreignHeld(mod, declaration, node, name, depth);
    if (foreign) return foreign;
    const registry = declaration && importedRegistry(mod, declaration);
    if (registry) return propertyValues(mod, registry, name, depth + 1);
    // The state of `useState`, a computed key in a pattern: what it may hold.
    const bound = declaration && declaration.getSourceFile().fileName === mod.file ? boundValues(mod, declaration, depth) : undefined;
    if (bound) {
      let state: PropertyValues = { ...none, params: bound.params.map((param) => ({ ...param, path: [...param.path, name] })), unknown: bound.unknown };
      for (const value of bound.values) state = merge(state, propertyValues(mod, value, name, depth + 1), false);
      return state;
    }
    // `const [head] = columns`, `for (const column of columns)`: what is there in the list or object.
    const source = declaration && declaration.getSourceFile().fileName === mod.file &&
      (declaration.kind === k.BindingElement || declaration.kind === k.VariableDeclaration) ? bindingSource(mod, declaration) : undefined;
    if (source && !('param' in source)) {
      // (What it cannot see into is reported at the name, where it is used.)
      const found = valuesAlong(mod, source.expression, [...source.path, name], depth + 1);
      return found.unknown ? { ...found, unknown: node } : found;
    }
  }
  // `columns[i].cell`, `cellByKey[key]`, `columns.find(...)!.cell`, `config.columns`: the property of each value it may pick.
  const picked = pickedValues(mod, node, depth);
  if (picked) {
    let state: PropertyValues = { ...none, params: picked.params.map((param) => ({ ...param, path: [...param.path, name] })), unknown: picked.unknown };
    for (const value of picked.values) state = merge(state, propertyValues(mod, value, name, depth + 1), false);
    return state;
  }
  // Anything else may define it when its type has it, or says nothing about it (`any`).
  const type = withoutNullish(mod, typeAt(mod, node));
  const loose = !!(type.flags & (mod.host.backend.sync.TypeFlags.Any | mod.host.backend.sync.TypeFlags.Unknown));
  return loose || mod.facts.propertySymbol(type, name) ? { ...none, unknown: node } : none;
}

/**
 * What a `const` another module declares holds at a name (`export const shared = new Base()`, imported, re-exported
 * or read through a namespace), asked of that module (`heldValues`), for `propertyValues`. Writes onto it may be in any
 * module, also one this module does not reach through imports (`Object.setPrototypeOf(shared, Done.prototype)` there):
 * the result depends on all of them. Undefined for any other declaration.
 */
function foreignHeld(mod: ModuleAnalysis, declaration: Ast.Node | undefined, node: Ast.Node, name: string, depth: number): PropertyValues | undefined {
  if (declaration?.kind !== mod.kind.VariableDeclaration) return undefined;
  const file = declaration.getSourceFile().fileName;
  if (file === mod.file || isExternalPath(file)) return undefined;
  const held = mod.host.heldValues(declaration as Ast.VariableDeclaration, name, depth);
  if (!held) return undefined;
  mod.typeDispatched = true;
  return held.unknown && same(held.unknown, (declaration as Ast.VariableDeclaration).name) ? { ...held, unknown: node } : held;
}

/**
 * The function of the project a module exports as `name`, of an expression that is the module: a namespace import, a
 * module re-exported under a name (`export * as Short`), `await import('./short')`. Not a variable that holds one: what
 * it is set to says which (its type is one module's where they export the same).
 */
function moduleFunction(mod: ModuleAnalysis, node: Ast.Node, name: string): FnNode | undefined {
  const k = mod.kind;
  const loaded = node.kind === k.CallExpression && (node as Ast.CallExpression).expression.kind === k.ImportKeyword;
  if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression && !loaded) return undefined;
  const { SymbolFlags } = mod.host.backend.sync;
  const type = typeAt(mod, node);
  const module = loaded ? mod.checker.getAwaitedType(type) : type;
  if (!((module?.getSymbol()?.flags ?? 0) & SymbolFlags.ValueModule)) return undefined;
  if (!loaded) {
    const named = symbolAt(mod, node.kind === k.Identifier ? node : (node as Ast.PropertyAccessExpression).name);
    const symbol = named && named.flags & SymbolFlags.Alias ? mod.facts.aliased(named) : named;
    if (!((symbol?.flags ?? 0) & SymbolFlags.ValueModule)) return undefined;
  }
  const member = mod.facts.propertySymbol(module!, name);
  const symbol = member && member.flags & SymbolFlags.Alias ? mod.facts.aliased(member) : member;
  const fn = functionFromDeclaration(mod, (symbol?.valueDeclaration ?? symbol?.declarations[0])?.resolve(), 1);
  return fn && !isExternalPath(fn.getSourceFile().fileName) ? fn : undefined;
}

/**
 * Whether a value that is a module of the project (`let m = Short`, `modules.get(key)!`) may be another one than its type
 * names: where this module imports a second one whole that exports a function as `name` too, the checker takes the one
 * type for both when they export the same.
 */
export function mayBeOtherModule(mod: ModuleAnalysis, receiver: Ast.Node, name: string): boolean {
  const k = mod.kind;
  const { SymbolFlags, TypeFlags } = mod.host.backend.sync;
  const type = withoutNullish(mod, typeAt(mod, receiver));
  const parts = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  const modules = parts.filter((part) => (part.getSymbol()?.flags ?? 0) & SymbolFlags.ValueModule);
  const own = modules[0]?.getSymbol();
  if (!own || moduleFunction(mod, skipOuter(mod, receiver), name)) return false;
  if (modules.length > 1) return true;
  return mod.sourceFile.statements.some((statement) => {
    const bindings = statement.kind === k.ImportDeclaration ? (statement as Ast.ImportDeclaration).importClause?.namedBindings : undefined;
    if (bindings?.kind !== k.NamespaceImport) return false;
    const other = typeAt(mod, (bindings as Ast.NamespaceImport).name);
    return other.getSymbol()?.id !== own.id && !!mod.facts.propertySymbol(other, name);
  });
}

/** Whether an expression is the name of a namespace import (`import * as instances from './instances'`). */
function isNamespaceImport(mod: ModuleAnalysis, node: Ast.Node): boolean {
  if (node.kind !== mod.kind.Identifier) return false;
  const symbol = symbolAt(mod, node);
  return !!symbol?.declarations.some((handle) => handle.resolve()?.kind === mod.kind.NamespaceImport);
}

/**
 * What a `const` of this module holds at a name, for `propertyValues` here and in modules that import it: what
 * its initializer holds (a ref's: what it is made with and what is assigned to it). Unknown (its name) where this
 * module writes into it, or another module may (an exported registry another module fills). Undefined for any
 * other declaration.
 */
export function heldValues(mod: ModuleAnalysis, variable: Ast.VariableDeclaration, name: string, depth: number): PropertyValues | undefined {
  if (!variable.initializer || !isConstName(mod, variable.name)) return undefined;
  // `ref.current` of `const ref = useRef(renderDone)`: what it is made with, and what is assigned to it.
  const ref = name === 'current' ? refValues(mod, variable) : undefined;
  if (ref) return ref;
  // An object this module writes into (`cells.done = ...`), or another module may (`registry.cell = ...` there):
  // see `importedRegistry`. What it holds is not all written in its literal.
  // (Not a write onto an instance made here that `writtenMembers` follows: `const r = new Base(); r.render = f`, in any
  // module and through any name of its type, also a function it is handed to that sets its prototype.)
  const made = skipOuter(mod, variable.initializer).kind === mod.kind.NewExpression;
  const written: PropertyValues = { values: [], params: [], unknown: variable.name, definite: false };
  if (assignedWrite(mod, variable, made) ||
    (!made && variable.name.kind === mod.kind.Identifier && exportedAs(mod, variable) !== undefined && mod.host.listWriter(variable))) return written;
  const held = propertyValues(mod, variable.initializer, name, depth + 1, variable);
  // (Asked last: what the initializer holds is out of sight as it is for most values, `todos.map` of a query's list.)
  return !made && !held.unknown && memberWrittenElsewhere(mod, variable, name) ? written : held;
}

/**
 * The elements a list may hold, for `propertyValues` with `ELEMENT`: those of an array
 * literal (and of arrays spread into it), of a `const` holding one, of either branch
 * of a conditional, and any element of a parameter path. Anything else is unknown.
 */
/**
 * What the values a function of the project returns hold at `name` (`ELEMENT`: a list's
 * items), asked of the function's own module (see `returnedValues`). Undefined for a call
 * of a library function, of several functions, or of one whose every way out is no `return`.
 */
function returnedHolds(mod: ModuleAnalysis, call: Ast.CallExpression, name: string, depth: number): PropertyValues | undefined {
  if (isExternalCall(mod, call)) return undefined;
  const [fn, ...others] = calleeBodies(mod, call);
  if (!fn || others.length) return undefined;
  const back = handedBack(mod, call, fn);
  if (back) return propertyValues(mod, back, name, depth + 1);
  return fn.getSourceFile().fileName === mod.file ? returnedValues(mod, fn, name, depth) : mod.host.returnedValues(fn, name, depth);
}

/**
 * The argument a call gives back: `const defineCells = <T>(cells: T) => cells`, a function that does nothing with a
 * parameter but return it (the one place its body names it).
 */
function handedBack(mod: ModuleAnalysis, call: Ast.CallExpression, fn: FnNode): Ast.Node | undefined {
  const k = mod.kind;
  if (!fn.body || (fn as Ast.FunctionDeclaration).asteriskToken || (fn as Ast.FunctionDeclaration).modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword)) return undefined;
  const [returned, ...others] = returnedExpressions(mod, fn) ?? [];
  const name = returned && !others.length ? skipOuter(mod, returned) : undefined;
  if (name?.kind !== k.Identifier) return undefined;
  const { text } = name as Ast.Identifier;
  const index = fn.parameters.findIndex((parameter) => parameter.name.kind === k.Identifier && (parameter.name as Ast.Identifier).text === text);
  const parameter = fn.parameters[index];
  if (!parameter || parameter.initializer || parameter.dotDotDotToken) return undefined;
  let uses = 0;
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.Identifier && (node as Ast.Identifier).text === text) uses++;
    node.forEachChild(visit);
  };
  visit(fn.body);
  const given = call.arguments.slice(0, index + 1);
  return uses === 1 && given.length > index && !given.some((argument) => argument.kind === k.SpreadElement) ? given[index] : undefined;
}

/**
 * What the values a function of this module returns hold at `name` (`ELEMENT`: a list's
 * items), as `propertyValues` finds it. Its own parameters mean nothing where it is called:
 * a value read through one is unknown.
 */
export function returnedValues(mod: ModuleAnalysis, fn: FnNode, name: string, depth: number): PropertyValues | undefined {
  // A generator's items are what it yields (`yield A`, and the items of `yield* list`), not what it returns.
  if ((fn as Ast.FunctionDeclaration).asteriskToken) return yieldedValues(mod, fn, name, depth);
  const returned = returnedExpressions(mod, fn);
  if (!returned) return undefined;
  let state: PropertyValues | undefined;
  for (const value of returned) {
    const inner = propertyValues(mod, value, name, depth + 1);
    const found: PropertyValues = inner.params.length ? { values: [], params: [], unknown: value, definite: false } : inner;
    state = state ? { values: [...state.values, ...found.values], params: [], unknown: state.unknown ?? found.unknown, definite: state.definite && found.definite } : found;
  }
  return state ?? { values: [], params: [], unknown: undefined, definite: false };
}

/** For `returnedValues`: the items a generator yields (`ELEMENT`); anything else it hands out is unknown. */
function yieldedValues(mod: ModuleAnalysis, fn: FnNode, name: string, depth: number): PropertyValues {
  const k = mod.kind;
  const state: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
  if (name !== ELEMENT || !fn.body) return { ...state, unknown: fn };
  const visit = (node: Ast.Node) => {
    if (isFunctionBoundary(mod, node)) return;
    if (node.kind === k.YieldExpression) {
      const yielded = node as Ast.YieldExpression;
      if (!yielded.expression) return;
      if (yielded.asteriskToken) {
        const inner = propertyValues(mod, yielded.expression, ELEMENT, depth + 1);
        state.values.push(...inner.values);
        // Its own parameters mean nothing where it is called (see `returnedValues`).
        state.unknown ??= inner.params.length ? yielded.expression : inner.unknown;
      } else state.values.push(yielded.expression);
    }
    node.forEachChild(visit);
  };
  fn.body.forEachChild(visit);
  return state;
}

function elementValues(mod: ModuleAnalysis, node: Ast.Node, depth: number): PropertyValues {
  const k = mod.kind;
  const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
  const merge = (a: PropertyValues, b: PropertyValues): PropertyValues =>
    ({ values: [...a.values, ...b.values], params: [...a.params, ...b.params], unknown: a.unknown ?? b.unknown, definite: false });
  if (node.kind === k.ArrayLiteralExpression) {
    let state = none;
    for (const element of (node as Ast.ArrayLiteralExpression).elements) {
      if (element.kind === k.SpreadElement) state = merge(state, propertyValues(mod, (element as Ast.SpreadElement).expression, ELEMENT, depth + 1));
      else if (element.kind !== k.OmittedExpression) state = merge(state, { ...none, values: [element] });
    }
    return state;
  }
  if (node.kind === k.ConditionalExpression) {
    const conditional = node as Ast.ConditionalExpression;
    return merge(propertyValues(mod, conditional.whenTrue, ELEMENT, depth + 1), propertyValues(mod, conditional.whenFalse, ELEMENT, depth + 1));
  }
  const param = paramPathOf(mod, node);
  if (param) return { ...none, params: [{ ...param, path: [...param.path, ELEMENT] }] };
  // `[...handlers]`, `for (const [key, fn] of handlers)` of a `const` Map written out: its pairs as written.
  if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
    const pairs = mapValues(mod, node, undefined, 'pair');
    if (pairs) return pairs;
  }
  if (node.kind === k.Identifier) {
    const declaration = declarationOf(mod, node);
    if (declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === mod.file) {
      const variable = declaration as Ast.VariableDeclaration;
      if (variable.initializer && isConstName(mod, variable.name) && !mutatedList(mod, variable) &&
          !(variable.name.kind === mod.kind.Identifier && exportedAs(mod, variable) !== undefined && mod.host.listWriter(variable))) {
        return propertyValues(mod, variable.initializer, ELEMENT, depth + 1);
      }
    }
    const registry = declaration && importedRegistry(mod, declaration);
    if (registry) return propertyValues(mod, registry, ELEMENT, depth + 1);
  }
  if (depth < 8 && node.kind === k.CallExpression) {
    const derived = derivedElements(mod, node as Ast.CallExpression, depth);
    if (derived) return derived;
    // `useColumns()`, `sortersOf()` of another module: the items of the lists the function returns.
    const held = returnedHolds(mod, node as Ast.CallExpression, ELEMENT, depth);
    if (held) return held;
  }
  const picked = pickedValues(mod, node, depth);
  if (picked) {
    let state: PropertyValues = { ...none, params: picked.params.map((param) => ({ ...param, path: [...param.path, ELEMENT] })), unknown: picked.unknown };
    for (const value of picked.values) state = merge(state, elementValues(mod, skipOuter(mod, value), depth + 1));
    return state;
  }
  // Any other list, Map, Set or iterator: what it hands out is out of sight. (Not "nothing": a call of what it holds
  // would select nothing then, see `spreadCallees`.)
  return isListValue(mod, node) || isIterable(mod, node) ? { ...none, unknown: node } : none;
}

/** Whether a value may hand out items when iterated, other than a string: a Map, a Set, an iterator, a generator, anything with `[Symbol.iterator]`. */
export function isIterable(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const type = mod.checker.getNonNullableType(typeAt(mod, node));
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  return members.some((member) => {
    if (member.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
    if (member.flags & TypeFlags.StringLike || !(member.flags & TypeFlags.Object)) return false;
    return mod.checker.getPropertiesOfType(member).some((property) => /^__@(?:iterator|asyncIterator)\b/.test(property.name) || property.name === 'next');
  });
}

/**
 * The elements of a list another one is made from, for `elementValues`: the same
 * elements (`filter`, `slice`, `toSorted`, `concat`, `Array.from(list)`, ...), what the
 * callback of `map` returns (`columns.map((column) => column.cell)`, whose parameter
 * is followed to the list's elements by `bindersOf`), the values of an object
 * (`Object.values(cellByKey)`). Undefined for any other call.
 */
function derivedElements(mod: ModuleAnalysis, call: Ast.CallExpression, depth: number): PropertyValues | undefined {
  const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
  const merge = (a: PropertyValues, b: PropertyValues): PropertyValues =>
    ({ values: [...a.values, ...b.values], params: [...a.params, ...b.params], unknown: a.unknown ?? b.unknown, definite: false });
  const mapped = (list: Ast.Node, callback: Ast.Node | undefined): PropertyValues => {
    const fn = callback && skipOuter(mod, callback);
    if (!fn) return propertyValues(mod, list, ELEMENT, depth + 1);
    const returned = isFunctionLiteral(mod, fn) ? returnedExpressions(mod, fn) : undefined;
    return returned ? { ...none, values: returned } : { ...none, unknown: fn };
  };
  const member = calleeMember(mod, call.expression);
  if (!member?.name) return undefined;
  if (isGlobalObject(mod, member.receiver, 'Object')) {
    const [object] = call.arguments;
    if (!object || call.arguments.length !== 1) return undefined;
    if (member.name === 'values') return objectValues(mod, object, depth);
    // `Object.keys`: strings.
    if (member.name === 'keys') return none;
    return undefined;
  }
  if (isGlobalObject(mod, member.receiver, 'Array') && member.name === 'from' && call.arguments[0]) {
    return mapped(call.arguments[0], call.arguments[1]);
  }
  // `handlers.values()`, `handlers.entries()`, `handlers.keys()` of a `const` Map written out.
  if ((member.name === 'values' || member.name === 'entries' || member.name === 'keys') && !call.arguments.length) {
    const held = mapValues(mod, member.receiver, undefined, member.name === 'values' ? 1 : member.name === 'keys' ? 0 : 'pair');
    if (held) return held;
  }
  if (!isListValue(mod, member.receiver)) return undefined;
  // `list.values()`: its elements; `list.keys()`: numbers. (`list.entries()`: pairs, see `valuesAlong`.)
  if (member.name === 'values' && !call.arguments.length) return propertyValues(mod, member.receiver, ELEMENT, depth + 1);
  if (member.name === 'keys' && !call.arguments.length) return none;
  if (SAME_ELEMENTS.has(member.name)) {
    let state = propertyValues(mod, member.receiver, ELEMENT, depth + 1);
    // What it adds: `list.concat(more, item)`, `list.toSpliced(0, 1, item, ...items)`.
    const spliced = member.name === 'toSpliced';
    if (!spliced && member.name !== 'concat') return state;
    const args = call.arguments.flatMap((arg) => arg.kind === mod.kind.SpreadElement ? spreadItems(mod, (arg as Ast.SpreadElement).expression) ?? [arg] : [arg]);
    for (const [index, arg] of args.entries()) {
      if (arg.kind === mod.kind.SpreadElement) {
        state = merge(state, spliced && index > 1 ? propertyValues(mod, (arg as Ast.SpreadElement).expression, ELEMENT, depth + 1) : { ...none, unknown: arg });
      } else if (spliced ? index > 1 : !isListValue(mod, arg)) state = merge(state, { ...none, values: [arg] });
      else if (!spliced) state = merge(state, propertyValues(mod, arg, ELEMENT, depth + 1));
    }
    return state;
  }
  if (member.name === 'map') return mapped(member.receiver, call.arguments[0]);
  return undefined;
}

/**
 * `Object`, `Array`, `Promise`, `undefined`: the global of that name, not a binding of the project's (a parameter named
 * `undefined`, a local `JSON`) or an import of a package's (`import { Promise } from 'bluebird'`). The name's value is
 * declared by no file (`undefined`), or by a library's at the global scope: a default lib, the DOM's, `@types/node`'s.
 * By the value's declaration (`declare var Promise`), so a project's `declare global { interface Promise<T> }` does not
 * make it the project's. Not resolved to a node: what the checker says of the name, in this file (QA13 #3, #17).
 */
export function isGlobalObject(mod: ModuleAnalysis, node: Ast.Node, name: string): boolean {
  const inner = skipOuter(mod, node);
  if (inner.kind !== mod.kind.Identifier || (inner as Ast.Identifier).text !== name) return false;
  const symbol = symbolAt(mod, inner);
  if (!symbol) return true;
  // Imported: a module's export, which an identifier reaches only by an import.
  if (symbol.flags & mod.host.backend.sync.SymbolFlags.Alias) return false;
  const handle = symbol.valueDeclaration ?? symbol.declarations[0];
  return !handle || isExternalPath(handle.path);
}

/** What any property of an object may hold: each property its type has, as `propertyValues` finds it. */
export function objectValues(mod: ModuleAnalysis, object: Ast.Node, depth: number): PropertyValues {
  const { TypeFlags } = mod.host.backend.sync;
  const type = withoutNullish(mod, typeAt(mod, object));
  let state: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
  // Properties the type does not list (an index signature, `any`) may hold anything.
  if (isLoose(mod, type) || type.flags & (TypeFlags.Any | TypeFlags.Unknown) ||
      mod.checker.getIndexInfosOfType(type).length) state.unknown = object;
  for (const property of mod.checker.getPropertiesOfType(type)) {
    const found = propertyValues(mod, object, property.name, depth + 1);
    state = { values: [...state.values, ...found.values], params: [...state.params, ...found.params], unknown: state.unknown ?? found.unknown, definite: false };
  }
  return state;
}

/**
 * What a `const` Map of this module written out with its entries holds under the keys an
 * expression may be (`byName.get(kind)` of `new Map([['text', renderText], ['done',
 * renderDone]])`): the values of the entries with one of those keys, of every entry when
 * the compiler cannot tell the key. Unknown for a Map that is changed or handed on (`set`,
 * `delete`, passed to a function, exported) or written another way; undefined for a
 * receiver that is no such `const`.
 */
/** `unknown` for `mapValues`, `refValues`, `boundValues`, remembering why for the error (see `reportUnresolved`). */
function lostKept(mod: ModuleAnalysis, node: Ast.Node, why: string): PropertyValues {
  mod.keptLost.set(keyOf(node), why);
  return { values: [], params: [], unknown: node, definite: false };
}

/** Where a name is used, for `lostKept`: `"ref" is handed on at a.ts:3:5 (\`keep(ref)\`)`. */
export function usedAt(mod: ModuleAnalysis, name: string, how: string, node: Ast.Node): string {
  return `"${name}" is ${how} at ${mod.host.position(node)} (\`${foreignText(mod, node)}\`)`;
}

export function mapValues(mod: ModuleAnalysis, receiver: Ast.Node, key: Ast.Node | undefined, part: 0 | 1 | 'pair' = 1): PropertyValues | undefined {
  const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
  const entries = constMapEntries(mod, receiver);
  if (!entries || !('pairs' in entries)) return entries;
  const keys = key && keysOf(mod, key, key, false);
  const out: PropertyValues = { ...none, values: [] };
  for (const { pair, key: literal, parts } of entries.pairs) {
    if (keys && literal !== undefined && !keys.includes(literal)) continue;
    out.values.push(part === 'pair' ? pair : parts[part]!);
  }
  return out;
}

/**
 * The entries of a `const` Map of the project written out (`new Map([['text', renderText], ...])`) that only reads
 * use (`get`, `has`, `size`, what lists its entries, iterating it: `for…of`, a spread, `Array.from`), here or, exported,
 * in every module that can name it: each pair as written, with its key when that is a literal. `unknown` (with why)
 * for one changed, handed on or not written out; undefined for anything that is no such `const`.
 */
export function constMapEntries(mod: ModuleAnalysis, receiver: Ast.Node): { pairs: { pair: Ast.Node; key: string | undefined; parts: readonly Ast.Node[] }[] } | PropertyValues | undefined {
  const k = mod.kind;
  const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
  const node = skipOuter(mod, receiver);
  // Its name, or `defs.handlers` of `import * as defs`.
  const named = node.kind === k.Identifier ? node
    : node.kind === k.PropertyAccessExpression && isNamespaceImport(mod, skipOuter(mod, (node as Ast.PropertyAccessExpression).expression))
      ? (node as Ast.PropertyAccessExpression).name : undefined;
  const variable = named && declarationOf(mod, named);
  if (variable?.kind !== k.VariableDeclaration) return undefined;
  const home = variable.getSourceFile().fileName;
  const foreign = home !== mod.file;
  if (foreign && isExternalPath(home)) return undefined;
  const { initializer, name } = variable as Ast.VariableDeclaration;
  const made = initializer && skipOuter(mod, initializer);
  if (made?.kind !== k.NewExpression || name.kind !== k.Identifier || !isConstName(mod, name) ||
      !isGlobalObject(mod, (made as Ast.NewExpression).expression, 'Map')) return undefined;
  const [list, ...more] = (made as Ast.NewExpression).arguments ?? [];
  const entries = list && skipOuter(mod, list);
  const label = (name as Ast.Identifier).text;
  if (more.length || entries?.kind !== k.ArrayLiteralExpression) return lostKept(mod, made, `${usedAt(mod, label, 'made', made)} of entries the compiler does not see written out`);
  // Only read: `get`, `has`, `size`, and what lists its entries; here, or (exported) in every module that can name it.
  const exported = foreign || exportedAs(mod, variable as Ast.VariableDeclaration) !== undefined;
  // (What another module does with it is part of what it holds, also one this module does not import.)
  if (exported) mod.typeDispatched = true;
  const use = exported ? mod.host.mapUse(variable as Ast.VariableDeclaration) : mapUseIn(mod, variable as Ast.VariableDeclaration);
  if (use === 'unseen') return { ...none, unknown: node };
  if (use) return lostKept(mod, use.node, `${usedAt(mod, label, use.changed ? 'changed' : 'handed on', use.node)}, so the functions it holds are not all the ones written where it is declared`);
  const pairs: { pair: Ast.Node; key: string | undefined; parts: readonly Ast.Node[] }[] = [];
  for (const element of (entries as Ast.ArrayLiteralExpression).elements) {
    const pair = skipOuter(mod, element);
    const parts = pair.kind === k.ArrayLiteralExpression ? (pair as Ast.ArrayLiteralExpression).elements : undefined;
    if (!parts || parts.length !== 2 || parts.some((part) => part.kind === k.SpreadElement)) return lostKept(mod, element, `${usedAt(mod, label, 'given an entry', element)} the compiler does not see written out`);
    const written = skipOuter(mod, parts[0]!);
    const key = written.kind === k.StringLiteral || written.kind === k.NoSubstitutionTemplateLiteral || written.kind === k.NumericLiteral
      ? (written as Ast.StringLiteral).text : undefined;
    pairs.push({ pair, key, parts });
  }
  return { pairs };
}

/** Whether an expression is iterated where it is written, and only read: `for (… of it)`, `[...it]`, `Array.from(it)` (whose mapping function is followed like any callback). */
function iteratedAt(mod: ModuleAnalysis, reference: Ast.Node): boolean {
  const k = mod.kind;
  let node = reference;
  while (node.parent && isWrapper(mod, node.parent)) node = node.parent;
  const parent = node.parent;
  if (!parent) return false;
  if (parent.kind === k.ForOfStatement) return same((parent as Ast.ForOfStatement).expression, node);
  if (parent.kind === k.SpreadElement) return parent.parent?.kind === k.ArrayLiteralExpression;
  if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node)) {
    const member = calleeMember(mod, (parent as Ast.CallExpression).expression);
    return member?.name === 'from' && isGlobalObject(mod, member.receiver, 'Array');
  }
  return false;
}

/**
 * The first use of a `const` Map in this module that is not a read (`get`, `has`, `size`, what lists its entries, an
 * `export { handlers }`): a call that changes it (`set`, `delete`, `clear`), or where it is handed on. `unseen` when
 * the compiler cannot list its names here. For `mapValues`, here and (`Host.mapUse`) in the modules that can name it.
 */
export function mapUseIn(mod: ModuleAnalysis, variable: Ast.VariableDeclaration): { node: Ast.Node; changed: boolean } | 'unseen' | undefined {
  const k = mod.kind;
  const references = namesOf(mod, variable);
  if (!references) return 'unseen';
  for (const reference of references) {
    const parent = reference.parent;
    if (parent?.kind === k.ExportSpecifier) continue;
    const method = parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, reference) ? (parent as Ast.PropertyAccessExpression).name.text : undefined;
    if (method !== undefined && MAP_READS.has(method)) continue;
    // Iterated: `for (const [key, fn] of handlers)`, `[...handlers]`, `Array.from(handlers)`.
    if (iteratedAt(mod, reference)) continue;
    const use = method !== undefined && parent.parent?.kind === k.CallExpression ? parent.parent : callAround(mod, reference) ?? reference;
    return { node: use, changed: method === 'set' || method === 'delete' || method === 'clear' };
  }
  return undefined;
}

/**
 * What `ref.current` may hold, of a `const ref = useRef(value)` of this module: the value,
 * and each one assigned to `ref.current` here. Unknown when the ref is handed on (`<input
 * ref={ref} />`, a function given it; not a hook's list of dependencies), which may set it; undefined for a variable that
 * `useRef` does not make.
 */
export function refValues(mod: ModuleAnalysis, variable: Ast.VariableDeclaration): PropertyValues | undefined {
  const k = mod.kind;
  const made = variable.initializer && skipOuter(mod, variable.initializer);
  if (made?.kind !== k.CallExpression || variable.name.kind !== k.Identifier || hookName(mod, (made as Ast.CallExpression).expression) !== 'useRef' ||
      !isExternalCall(mod, made as Ast.CallExpression)) return undefined;
  const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
  const [initial] = (made as Ast.CallExpression).arguments;
  const out: PropertyValues = { ...none, values: initial ? [initial] : [] };
  const references = namesOf(mod, variable);
  if (!references) return { ...none, unknown: variable.name };
  const label = (variable.name as Ast.Identifier).text;
  for (const reference of references) {
    const access = reference.parent;
    // A dependency of a hook (`useEffect(..., [ref])`) is compared, never written into.
    if (isDependencyList(mod, access)) continue;
    if (access?.kind !== k.PropertyAccessExpression || !same((access as Ast.PropertyAccessExpression).expression, reference) ||
        (access as Ast.PropertyAccessExpression).name.text !== 'current') {
      const use = callAround(mod, reference) ?? reference;
      return lostKept(mod, use, `${usedAt(mod, label, 'handed on', use)}, where what is assigned to "${label}.current" is out of sight`);
    }
    const write = writtenAt(mod, access);
    if (!write) continue;
    // `ref.current = read`, and in a pattern whose value is written out: `[ref.current] = [read]`, `for (ref.current of [read])`.
    const values = patternSources(mod, access).map((source) => writtenOut(mod, source));
    if (!values.length || values.includes(undefined)) return lostKept(mod, write, `${usedAt(mod, `${label}.current`, 'changed', write)} with what the compiler does not follow`);
    out.values.push(...values.flatMap((value) => value!));
  }
  return out;
}

/**
 * What a name a pattern binds holds, for `propertyValues` and `callbacksIn`: a state, a member under a computed key (see
 * `patternValues`), or one with a default (`const { render = renderText } = options`): what is there, or the default.
 */
export function boundValues(mod: ModuleAnalysis, declaration: Ast.Node | undefined, depth: number): PropertyValues | undefined {
  const k = mod.kind;
  const held = patternValues(mod, declaration, depth);
  if (held || declaration?.kind !== k.BindingElement) return held;
  const defaults: { expression: Ast.Node; path: readonly string[] }[] = [];
  const path: string[] = [];
  let at: Ast.Node = declaration;
  while (at.kind === k.BindingElement) {
    const element = at as Ast.BindingElement;
    if (element.initializer && !isNullish(mod, element.initializer)) defaults.push({ expression: element.initializer, path: [...path] });
    path.unshift(element.parent.kind === k.ArrayBindingPattern ? String((element.parent as Ast.ArrayBindingPattern).elements.indexOf(element))
      : nameOfProperty(mod, element.propertyName ?? element.name) ?? '');
    at = element.parent.parent;
  }
  // (Of a parameter's own pattern: its callers and its default are asked by its path.)
  const source = defaults.length && at.kind === k.VariableDeclaration ? bindingSource(mod, declaration) : undefined;
  if (!source || !('expression' in source)) return undefined;
  const out: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
  for (const { expression, path: below } of [source, ...defaults]) {
    const found = valuesAlong(mod, expression, below, depth + 1);
    out.values.push(...found.values);
    out.params.push(...found.params);
    out.unknown ??= found.unknown;
  }
  return out;
}

/**
 * What a name a pattern binds holds, where the pattern is one the compiler follows
 * itself: the state of `useState` (`const [render, setRender] = useState(() =>
 * renderText)`: what its initializer returns, as React calls a function it is given,
 * or the value; and what each call of the setter here sets, a function being an update
 * React calls); a computed key (`const { [kind]: Widget } = widgets`: what `widgets[kind]`
 * picks). Undefined for any other declaration.
 */
export function patternValues(mod: ModuleAnalysis, declaration: Ast.Node | undefined, depth: number): PropertyValues | undefined {
  const k = mod.kind;
  if (declaration?.kind !== k.BindingElement) return undefined;
  const element = declaration as Ast.BindingElement;
  const pattern = element.parent;
  const variable = pattern.parent;
  const initializer = variable?.kind === k.VariableDeclaration ? (variable as Ast.VariableDeclaration).initializer : undefined;
  if (!initializer || element.dotDotDotToken) return undefined;
  const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
  if (pattern.kind === k.ObjectBindingPattern) {
    if (element.propertyName?.kind !== k.ComputedPropertyName || !element.name || !isConstName(mod, element.name)) return undefined;
    const keys = keysOf(mod, (element.propertyName as Ast.ComputedPropertyName).expression, element, false);
    if (!keys) return objectValues(mod, initializer, depth + 1);
    let state = none;
    for (const key of keys) {
      const found = propertyValues(mod, initializer, key, depth + 1);
      state = { values: [...state.values, ...found.values], params: [...state.params, ...found.params], unknown: state.unknown ?? found.unknown, definite: false };
    }
    return state;
  }
  const made = skipOuter(mod, initializer);
  if (!same((pattern as Ast.ArrayBindingPattern).elements[0], element) || made.kind !== k.CallExpression ||
      hookName(mod, (made as Ast.CallExpression).expression) !== 'useState' || !isExternalCall(mod, made as Ast.CallExpression)) return undefined;
  const out: PropertyValues = { ...none, values: [] };
  const setterElement = (pattern as Ast.ArrayBindingPattern).elements[1];
  const setterName = setterElement?.kind === k.BindingElement && (setterElement as Ast.BindingElement).name?.kind === k.Identifier
    ? ((setterElement as Ast.BindingElement).name as Ast.Identifier).text : 'the setter';
  const add = (value: Ast.Node | undefined, at: Ast.Node, update: boolean): void => {
    if (!value) return;
    const inner = skipOuter(mod, value);
    if (isFunctionLiteral(mod, inner)) {
      const returned = returnedExpressions(mod, inner as FnNode);
      if (!returned) {
        if (!out.unknown) out.unknown = lostKept(mod, at, `${usedAt(mod, update ? setterName : 'useState', 'given a function', at)} whose returns the compiler does not see`).unknown;
        return;
      }
      const previous = update ? (inner as FnNode).parameters[0] : undefined;
      for (const leaf of returnedLeaves(mod, returned)) {
        // `setRender((previous) => previous)`: the state as it was.
        const name = skipOuter(mod, leaf);
        if (previous && name.kind === k.Identifier && same(declarationOf(mod, name), previous)) continue;
        out.values.push(leaf);
      }
      return;
    }
    // A function written elsewhere, which React calls: the compiler does not follow what it returns.
    if (mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, inner))).length) {
      if (!out.unknown) out.unknown = lostKept(mod, at, `${usedAt(mod, update ? setterName : 'useState', 'given a function', at)}, which React calls for the state, and the compiler does not follow what it returns`).unknown;
    } else out.values.push(value);
  };
  add((made as Ast.CallExpression).arguments[0], made, false);
  const setter = (pattern as Ast.ArrayBindingPattern).elements[1];
  if (setter?.kind !== k.BindingElement) return out;
  const name = (setter as Ast.BindingElement).name;
  const symbol = name?.kind === k.Identifier ? symbolAt(mod, name) : undefined;
  if (!symbol) return { ...none, unknown: setter };
  for (const handle of symbolReferences(mod, symbol)) {
    const reference = handle.resolve();
    if (!reference || same(reference, name)) continue;
    const call = reference.parent;
    // A dependency of a hook (`useEffect(..., [setRender])`) is compared, never called.
    if (isDependencyList(mod, call)) continue;
    // Handed on (`keepSetter(setRender)`, a prop): what is set there is out of sight here.
    if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, reference)) {
      const use = callAround(mod, reference) ?? reference;
      if (!out.unknown) out.unknown = lostKept(mod, use, `${usedAt(mod, setterName, 'handed on', use)}, where what it sets is out of sight`).unknown;
    } else add((call as Ast.CallExpression).arguments[0], call, true);
  }
  return out;
}

