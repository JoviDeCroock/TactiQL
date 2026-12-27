/**
 * More of the module's syntax alone: the property a name spells, the names of accesses, functions,
 * elements and classes, a parameter's default.
 */
import type { Passed } from './analysis-results.ts';
import type { FnNode } from './analysis-types.ts';
import type { Ast } from '../checker/backend.ts';
import { same } from '../shared/node-keys.ts';
import type { ModuleAnalysis } from './module/module-analysis.ts';
import { isFnNode, isFunctionBoundary, isFunctionLiteral, isWrapper, memberSpelling, skipOuter, textOf } from './syntax-helpers.ts';
import { computedNames } from './places/passed-arguments.ts';
import { keysOf } from './resolution/read-keys.ts';
import { storeHookName } from './resolution/kept-data.ts';
import { providerNamed } from './contexts/context-shapes.ts';
import { isGlobalObject, jsxAttributes } from './spreads/held-values.ts';
import { stringKey } from './provenance.ts';
import { skipOuterUp } from './bindings/container-puts.ts';
import { hookName } from './returns/settled-bindings.ts';
import { returnedExpressions } from './spreads/returned-items.ts';
import { returnedLeaves } from './callbacks/returned-functions.ts';
import { namesBound } from './module/compiled-imports.ts';
import { valuesAlong } from './callbacks/parameter-paths.ts';
import { callbacksIn } from './callbacks/bound-callbacks.ts';

export function nameOfProperty(mod: ModuleAnalysis, name: Ast.Node | undefined): string | undefined {
  if (!name) return undefined;
  const k = mod.kind;
  if (name.kind === k.Identifier || name.kind === k.StringLiteral || name.kind === k.NoSubstitutionTemplateLiteral) {
    return (name as Ast.Identifier).text;
  }
  // `{ 1: x }` and `{ 0x1: x }` both name the property "1".
  if (name.kind === k.NumericLiteral) return String(Number((name as Ast.NumericLiteral).text));
  // `{ ['cb']: x }` is `{ cb: x }`, and so is `{ [key]: x }` with `const key = 'cb'`:
  // a key the checker types as one literal.
  if (name.kind === k.ComputedPropertyName) {
    const expression = skipOuter(mod, (name as Ast.ComputedPropertyName).expression);
    if (expression.kind === k.StringLiteral || expression.kind === k.NoSubstitutionTemplateLiteral || expression.kind === k.NumericLiteral) {
      return nameOfProperty(mod, expression);
    }
    if (expression.kind === k.Identifier || expression.kind === k.PropertyAccessExpression) {
      const names = computedNames(mod, expression);
      if (names?.length === 1) return names[0];
    }
  }
  return undefined;
}

/** The names an access can read: its name, or each name its key's type allows. */
export function accessNames(mod: ModuleAnalysis, access: Ast.Node): string[] {
  if (access.kind === mod.kind.PropertyAccessExpression) return [(access as Ast.PropertyAccessExpression).name.text];
  return keysOf(mod, (access as Ast.ElementAccessExpression).argumentExpression, access, false) ?? [];
}

/** Name a function goes by: its own, or that of the variable/property it is assigned to. */
export function functionName(mod: ModuleAnalysis, fn: FnNode): string | undefined {
  const k = mod.kind;
  if (fn.kind === k.MethodDeclaration) {
    const own = nameOfProperty(mod, fn.name) ?? memberSpelling(mod, fn.name);
    const owner = fn.parent as Ast.ClassDeclaration;
    const className = owner && (owner.kind === k.ClassDeclaration || owner.kind === k.ClassExpression) ? classNameOf(mod, owner) : undefined;
    return own && className ? `${className}_${own}` : own;
  }
  if (fn.kind !== k.ArrowFunction && fn.name) return fn.name.text;
  if (fn.kind === k.FunctionDeclaration) return mod.moduleName;
  let node: Ast.Node = fn;
  // `const setTodos = useStore((state) => state.setTodos)`: the variable holds what the store
  // returns, not the selector handed to it, which goes by the store and the variable
  // (`useStore_setTodos`): never the name of the store's own `setTodos`.
  let hook: string | undefined;
  for (let parent = node.parent; parent; node = parent, parent = node.parent) {
    switch (parent.kind) {
      case k.ParenthesizedExpression:
      case k.AsExpression:
      case k.SatisfiesExpression:
      case k.NonNullExpression:
      case k.TypeAssertionExpression:
        continue;
      case k.CallExpression:
        if (!hook && !same((parent as Ast.CallExpression).expression, node)) hook = storeHookName(mod, (parent as Ast.CallExpression).expression);
        continue;
      case k.VariableDeclaration: {
        const name = nameOfProperty(mod, (parent as Ast.VariableDeclaration).name);
        return hook && name ? `${hook}_${name}` : name;
      }
      case k.PropertyAssignment:
        return nameOfProperty(mod, (parent as Ast.PropertyAssignment).name);
      case k.BinaryExpression:
        // `cells.done = cells.done || ((todo) => ...)`: what the property holds where it had nothing.
        if ([k.BarBarToken, k.QuestionQuestionToken].includes((parent as Ast.BinaryExpression).operatorToken.kind) && same((parent as Ast.BinaryExpression).right, node)) {
          const outer = skipOuterUp(mod, parent.parent);
          if (outer.kind === k.BinaryExpression) continue;
          return undefined;
        }
        // `cells.done = (todo) => ...`: the property it is put in, as when it is written in the object.
        return assignedProperty(mod, parent as Ast.BinaryExpression, node);
      case k.PropertyDeclaration: {
        // `render = (todo: Todo) => ...` in a class: named after its class, as a method is.
        const own = nameOfProperty(mod, (parent as Ast.PropertyDeclaration).name) ?? memberSpelling(mod, (parent as Ast.PropertyDeclaration).name);
        const className = parent.parent && (parent.parent.kind === k.ClassDeclaration || parent.parent.kind === k.ClassExpression)
          ? classNameOf(mod, parent.parent as Ast.ClassLikeDeclaration) : undefined;
        return own && className ? `${className}_${own}` : own;
      }
      case k.ExportAssignment:
        return mod.moduleName;
      case k.JsxExpression: {
        // `<Show value={(todo) => todo.text}>`: the value of a context, which its readers call (see `contextFunctions`).
        const attribute = parent.parent;
        const element = attribute?.kind === k.JsxAttribute ? attribute.parent?.parent : undefined;
        const named = element && textOf(mod, (attribute as Ast.JsxAttribute).name) === 'value' ? providerNamed(mod, element) : undefined;
        if (!named) return undefined;
        // Named after the component providing it, and the how-manieth value of that context written there.
        let owner: Ast.Node | undefined = element!.parent;
        while (owner && !isFunctionBoundary(mod, owner)) owner = owner.parent;
        const ownerName = owner && isFnNode(mod, owner) ? functionName(mod, owner) : undefined;
        let ordinal = 0;
        const count = (node: Ast.Node): void => {
          if (node.pos >= element!.pos) return;
          const other = providerNamed(mod, node);
          if (other && textOf(mod, other) === textOf(mod, named) && isFunctionLiteral(mod, skipOuter(mod, jsxAttributes(mod, node as Ast.JsxOpeningElement).get('value') ?? node))) ordinal++;
          node.forEachChild(count);
        };
        if (owner) owner.forEachChild(count);
        return `${ownerName ? `${ownerName}_` : ''}${textOf(mod, named)}_value${ordinal ? `_${ordinal + 1}` : ''}`;
      }
      case k.ReturnStatement: {
        // `get onSelect() { return (todo) => ... }`: the getter's name.
        let owner: Ast.Node | undefined = parent.parent;
        while (owner && !isFunctionBoundary(mod, owner)) owner = owner.parent;
        return owner?.kind === k.GetAccessor ? nameOfProperty(mod, (owner as Ast.GetAccessorDeclaration).name) : undefined;
      }
    }
    return undefined;
  }
  return undefined;
}

/** `done` of `cells.done = value` or `cells['done'] = value`, where `value` is the right side. */
function assignedProperty(mod: ModuleAnalysis, binary: Ast.BinaryExpression, value: Ast.Node): string | undefined {
  const k = mod.kind;
  if (binary.operatorToken.kind !== k.EqualsToken || !same(binary.right, value)) return undefined;
  const left = skipOuter(mod, binary.left);
  if (left.kind === k.PropertyAccessExpression) return nameOfProperty(mod, (left as Ast.PropertyAccessExpression).name);
  if (left.kind === k.ElementAccessExpression) return stringKey(mod, (left as Ast.ElementAccessExpression).argumentExpression);
  return undefined;
}

/**
 * The function a function literal is returned by, through `?:`, `??`, `||` and the right of
 * `&&`: `return (todo) => ...`, `() => (todo) => ...`, `return done ? (t) => ... : (t) => ...`.
 * Not a getter's (named by `functionName`).
 */
function factoryOf(mod: ModuleAnalysis, value: Ast.Node): FnNode | undefined {
  const k = mod.kind;
  let node: Ast.Node = value;
  for (let depth = 0; node.parent && depth < 16; depth++) {
    const parent: Ast.Node = node.parent;
    if (isWrapper(mod, parent) || (parent.kind === k.ConditionalExpression && !same((parent as Ast.ConditionalExpression).condition, node))) {
      node = parent;
      continue;
    }
    if (parent.kind === k.BinaryExpression) {
      const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
      if (operator !== k.QuestionQuestionToken && operator !== k.BarBarToken &&
          !(operator === k.AmpersandAmpersandToken && same((parent as Ast.BinaryExpression).right, node))) return undefined;
      node = parent;
      continue;
    }
    // `return useCallback((todo) => ..., [])`, `return useMemo(() => (todo) => ..., [])`: what the hook gives back is it.
    if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node)) {
      const hook = hookName(mod, (parent as Ast.CallExpression).expression);
      if (hook !== 'useCallback' && hook !== 'useMemo') return undefined;
      node = parent;
      continue;
    }
    if (parent.kind === k.ArrowFunction) return same((parent as Ast.ArrowFunction).body, node) ? parent as FnNode : undefined;
    if (parent.kind !== k.ReturnStatement) return undefined;
    let owner: Ast.Node | undefined = parent.parent;
    while (owner && !isFunctionBoundary(mod, owner)) owner = owner.parent;
    return owner && isFnNode(mod, owner) ? owner : undefined;
  }
  return undefined;
}

/**
 * The name of a function literal a function returns, for its fragments: the factory's
 * (`makeText`, `Factory_render`, `by` of `const by = (key) => (todo) => ...`, the outer one's
 * for one returned by a returned function), numbered where the factory returns several
 * (`pick_1`, `pick_2`), and with `_returned` where a parameter of the factory has the name of
 * one of its own (`wrap(todo)` returning `(todo) => ...`), whose fragment the factory's is.
 */
export function returnedName(mod: ModuleAnalysis, fn: FnNode): string | undefined {
  const factory = isFunctionLiteral(mod, fn) ? factoryOf(mod, fn) : undefined;
  if (!factory) return undefined;
  // (Up the functions written around it, as deep as the source nests them: no cycle, and one step per level.)
  const base = functionName(mod, factory) ?? returnedName(mod, factory);
  if (!base) return undefined;
  const returned = returnedExpressions(mod, factory);
  const literals = returned ? returnedLeaves(mod, returned).flatMap((value) => functionsIn(mod, value)) : [];
  const index = literals.findIndex((other) => same(other, fn));
  const own = literals.length > 1 && index >= 0 ? `${base}_${index + 1}` : base;
  const taken = new Set(factory.parameters.flatMap((parameter) => namesBound(mod, parameter.name).map((name) => name.text)));
  return fn.parameters.some((parameter) => namesBound(mod, parameter.name).some((name) => taken.has(name.text))) ? `${own}_returned` : own;
}

/** The function literals a returned expression may give, also through `useCallback(...)` and `useMemo(() => ...)` (see `factoryOf`). */
function functionsIn(mod: ModuleAnalysis, returned: Ast.Node, depth = 0): Ast.Node[] {
  const value = skipOuter(mod, returned);
  if (isFunctionLiteral(mod, value)) return [value];
  const kept = depth > 4 ? undefined : keptByHook(mod, value);
  return kept ? returnedLeaves(mod, kept).flatMap((leaf) => functionsIn(mod, leaf, depth + 1)) : [];
}

/** What React's own `useCallback(fn, deps)` and `useMemo(() => value, deps)` give back, as written there: `fn`, and each `value`. */
export function keptByHook(mod: ModuleAnalysis, value: Ast.Node): readonly Ast.Node[] | undefined {
  const node = skipOuter(mod, value);
  if (node.kind !== mod.kind.CallExpression) return undefined;
  const { expression, arguments: [made] } = node as Ast.CallExpression;
  const hook = made && hookName(mod, expression);
  if (hook === 'useCallback') return [made!];
  const compute = hook === 'useMemo' ? skipOuter(mod, made!) : undefined;
  return compute && isFunctionLiteral(mod, compute) ? returnedExpressions(mod, compute) : undefined;
}

/**
 * The name of a function literal written as an item of a list, for its fragments: that of the
 * `const` holding the list or of the function returning it, numbered by its place
 * (`const sorters = [(a: Todo) => ..., ...]`: `sorters_1`, `sorters_2`).
 */
export function elementName(mod: ModuleAnalysis, fn: FnNode): string | undefined {
  const k = mod.kind;
  if (!isFunctionLiteral(mod, fn)) return undefined;
  let node: Ast.Node = fn;
  while (node.parent && isWrapper(mod, node.parent)) node = node.parent;
  const list = node.parent;
  if (list?.kind !== k.ArrayLiteralExpression) return undefined;
  const index = (list as Ast.ArrayLiteralExpression).elements.findIndex((element) => same(element, node));
  // `new Map([['text', (todo) => todo.text]])` in a `const`: the Map's name and the entry's key (`fns_text`).
  const entry = mapEntryName(mod, list as Ast.ArrayLiteralExpression, index);
  if (entry) return entry;
  let held: Ast.Node = list;
  while (held.parent && isWrapper(mod, held.parent)) held = held.parent;
  const declaration = held.parent;
  let base: string | undefined;
  if (declaration?.kind === k.VariableDeclaration && same((declaration as Ast.VariableDeclaration).initializer, held)) {
    base = nameOfProperty(mod, (declaration as Ast.VariableDeclaration).name);
  } else {
    const factory = factoryOf(mod, list);
    base = factory && (functionName(mod, factory) ?? returnedName(mod, factory));
  }
  return base && index >= 0 ? `${base}_${index + 1}` : undefined;
}

/** The name of a function written as a parameter's default (`(read = (todo) => todo.text) => ...` of `make`: `make_read`), for its fragment. */
export function defaultName(mod: ModuleAnalysis, fn: FnNode): string | undefined {
  const k = mod.kind;
  if (!isFunctionLiteral(mod, fn)) return undefined;
  let node: Ast.Node = fn;
  while (node.parent && isWrapper(mod, node.parent)) node = node.parent;
  const parameter = node.parent;
  if (parameter?.kind !== k.Parameter || !same((parameter as Ast.ParameterDeclaration).initializer, node) ||
      (parameter as Ast.ParameterDeclaration).name.kind !== k.Identifier) return undefined;
  const owner = parameter.parent;
  const base = owner && isFnNode(mod, owner) ? functionName(mod, owner) ?? returnedName(mod, owner) : undefined;
  return base && `${base}_${((parameter as Ast.ParameterDeclaration).name as Ast.Identifier).text}`;
}

/**
 * The functions a parameter's default may be (`read = (todo) => todo.text`), for `Host.bindersOf`: a call that passes
 * nothing there calls it. With `path`, also the defaults on the way to it in a pattern (`{ read = readText }`,
 * `{ options: { read } = { read: readText } }`). Undefined for a parameter without one.
 */
export function parameterDefault(mod: ModuleAnalysis, fn: FnNode, index: number, path: readonly string[]): Passed & { unknown?: Ast.Node } | undefined {
  const parameter = fn.parameters[index];
  const defaults: { expression: Ast.Node; path: readonly string[] }[] = [];
  let declared: Ast.ParameterDeclaration | Ast.BindingElement | undefined = parameter;
  for (let at = 0; declared; at++) {
    if (declared.initializer) defaults.push({ expression: declared.initializer, path: path.slice(at) });
    const pattern: Ast.Node | undefined = declared.name;
    const step = path[at];
    declared = step === undefined || pattern?.kind !== mod.kind.ObjectBindingPattern ? undefined
      : (pattern as Ast.ObjectBindingPattern).elements.find((element) => !element.dotDotDotToken && element.name && nameOfProperty(mod, element.propertyName ?? element.name) === step);
  }
  const out: Passed & { unknown?: Ast.Node } = { fns: [], params: [] };
  for (const { expression, path: below } of defaults) {
    const held = below.length ? valuesAlong(mod, expression, below) : { values: [expression], params: [], unknown: undefined };
    for (const value of held.values) callbacksIn(mod, value, out);
    out.params.push(...held.params);
    out.unknown ??= held.unknown;
  }
  return defaults.length ? out : undefined;
}

/** The name of the value of a `[key, value]` entry of a `const` Map written out (`fns_text`), for its fragment; undefined for anything else. */
function mapEntryName(mod: ModuleAnalysis, pair: Ast.ArrayLiteralExpression, index: number): string | undefined {
  const k = mod.kind;
  if (index !== 1 || pair.elements.length !== 2) return undefined;
  let written: Ast.Node = pair;
  while (written.parent && isWrapper(mod, written.parent)) written = written.parent;
  const list = written.parent;
  if (list?.kind !== k.ArrayLiteralExpression) return undefined;
  let entries: Ast.Node = list;
  while (entries.parent && isWrapper(mod, entries.parent)) entries = entries.parent;
  const made = entries.parent;
  if (made?.kind !== k.NewExpression || !same((made as Ast.NewExpression).arguments?.[0], entries) ||
      !isGlobalObject(mod, (made as Ast.NewExpression).expression, 'Map')) return undefined;
  let held: Ast.Node = made;
  while (held.parent && isWrapper(mod, held.parent)) held = held.parent;
  const declaration = held.parent;
  if (declaration?.kind !== k.VariableDeclaration || !same((declaration as Ast.VariableDeclaration).initializer, held)) return undefined;
  const base = nameOfProperty(mod, (declaration as Ast.VariableDeclaration).name);
  const label = (element: Ast.Node, position: number): string => {
    const each = skipOuter(mod, element);
    const first = each.kind === k.ArrayLiteralExpression ? (each as Ast.ArrayLiteralExpression).elements[0] : undefined;
    const key = first && skipOuter(mod, first);
    const spelled = key && (key.kind === k.StringLiteral || key.kind === k.NoSubstitutionTemplateLiteral || key.kind === k.NumericLiteral)
      ? (key as Ast.StringLiteral).text.replace(/\W+/g, '_') : undefined;
    return spelled || String(position + 1);
  };
  const { elements } = list as Ast.ArrayLiteralExpression;
  const position = elements.findIndex((element) => same(skipOuter(mod, element), pair));
  const own = label(pair, position);
  // `'a-b'` and `'a_b'`, or `'2'` before a key that is no literal: the later one goes by its place too.
  const taken = elements.slice(0, position).some((element, at) => label(element, at) === own);
  return base && `${base}_${own}${taken ? `_${position + 1}` : ''}`;
}

/**
 * The name of a class for the fragments of its methods: its own, or for a class
 * expression without one, the `const` that holds it (`const Done = class extends Base {}`)
 * or the function that returns it (a mixin, `WithDone`).
 */
function classNameOf(mod: ModuleAnalysis, owner: Ast.ClassLikeDeclaration): string | undefined {
  const k = mod.kind;
  if (owner.name) return owner.name.text;
  let node: Ast.Node = owner;
  for (let parent = node.parent; parent; node = parent, parent = node.parent) {
    if (isWrapper(mod, parent)) continue;
    if (parent.kind === k.VariableDeclaration) return nameOfProperty(mod, (parent as Ast.VariableDeclaration).name);
    if (parent.kind === k.ReturnStatement || isFunctionLiteral(mod, parent)) {
      let fn: Ast.Node | undefined = parent;
      while (fn && !isFnNode(mod, fn)) fn = fn.parent;
      return fn ? functionName(mod, fn as FnNode) : undefined;
    }
    return undefined;
  }
  return undefined;
}

