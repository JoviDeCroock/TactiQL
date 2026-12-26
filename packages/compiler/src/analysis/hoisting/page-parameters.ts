/**
 * Names an argument refers to: imports, locals, defaults, and the page parameter of a paged query.
 */
import type { Edit } from '../analysis-results.ts';
import type { FnNode, OperationMeta, PagesMeta } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { PAGE_PARAM } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import type { OperationIR, VariableDef } from '../../ir.ts';
import { graphqlName } from '../../project/module-names.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { contextBinding, contextHook } from '../ambient-values.ts';
import { pureCall, pureOperands } from './pure-calls.ts';
import { signalRead } from '../returns/settled-bindings.ts';
import { declarationOf, rootOf, typeAt } from '../checker-access.ts';
import { readsUndeclared } from './callback-locals.ts';
import { checkHoist, isInPlace } from './hoisted-arguments.ts';
import { isConstName } from '../bindings/assignments.ts';
import { calleeMember, isFunctionBoundary, isFunctionLiteral, isWrapper, textOf } from '../syntax-helpers.ts';
import { isDefinitionCallback, pagesOf } from '../operations/definition-operations.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { bindingOf } from '../module/compiled-calls.ts';
import { operationFor } from '../operations/operation-starts.ts';
import { textWithEdits } from '../operations/reducer-calls.ts';

/** `useContext(Ctx)` or `use(Ctx)` of a library, with `Ctx` a module-level context. */
export function isModuleContextRead(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  return call.arguments.length === 1 && !!contextHook(mod, call) && !!contextBinding(mod, call.arguments[0]!);
}

/** The first name in an expression that a definition cannot compute its variables from, for the message. */
export function foreignName(mod: ModuleAnalysis, expression: Ast.Node, meta: PagesMeta): Ast.Node | undefined {
  const k = mod.kind;
  let found: Ast.Node | undefined;
  const visit = (node: Ast.Node) => {
    if (found) return;
    // A conversion of the language's (`Number(limit)`): what it converts, not the function.
    if (pureCall(mod, node)) {
      for (const operand of pureOperands(mod, node as Ast.CallExpression)) visit(operand);
      return;
    }
    const signal = signalRead(mod, node);
    if (signal && !readsArgument(mod, signal, meta)) {
      found = node;
      return;
    }
    if (node.kind === k.PropertyAccessExpression && !readsArgument(mod, node, meta)) {
      found = node;
      return;
    }
    if (node.kind === k.Identifier && !(node.parent?.kind === k.PropertyAccessExpression && same((node.parent as Ast.PropertyAccessExpression).name, node))) {
      const declaration = declarationOf(mod, node);
      if (declaration && !(meta.param && within(declaration, meta.param)) && !(meta.arg && within(declaration, meta.arg)) &&
        !checkHoist(mod, node, metaOfPages(mod, meta))) found = node;
      return;
    }
    node.forEachChild(visit);
  };
  visit(expression);
  return found;
}

/** The operation meta whose `pages` is this. */
function metaOfPages(mod: ModuleAnalysis, pages: PagesMeta): OperationMeta {
  for (const meta of mod.operationMeta.values()) if (meta.pages === pages) return meta;
  throw new Error('tactiql: no operation for these pages');
}

/**
 * Whether a chain of property reads starts from a definition's argument, directly or
 * through a const local that holds such a chain (`const opts = p.opts; opts.limit`).
 */
export function readsArgument(mod: ModuleAnalysis, access: Ast.Node, meta: PagesMeta): boolean {
  const root = rootOf(mod, access);
  const declaration = root.kind === mod.kind.Identifier ? declarationOf(mod, root) : undefined;
  if (!declaration) return false;
  if (meta.param && within(declaration, meta.param)) return true;
  if (meta.arg && within(declaration, meta.arg)) return true;
  const initializer = argumentLocal(mod, declaration);
  return !!initializer && rootOf(mod, initializer).kind === mod.kind.Identifier && !same(rootOf(mod, initializer), root) &&
    readsArgument(mod, initializer, meta);
}

/**
 * The initializer of a const local declared in a definition's callback, `const opts = p.opts`:
 * computed from the argument and module constants (see `checkHoist`), it is known where the
 * variables are computed too, which evaluate the initializer in its place (see `pageParamEdits`).
 */
export function argumentLocal(mod: ModuleAnalysis, declaration: Ast.Node): Ast.Expression | undefined {
  const k = mod.kind;
  if (declaration.kind !== k.VariableDeclaration) return undefined;
  const variable = declaration as Ast.VariableDeclaration;
  if (variable.name.kind !== k.Identifier || !variable.initializer || !isConstName(mod, variable.name)) return undefined;
  for (let node: Ast.Node | undefined = variable.parent; node; node = node.parent) {
    if (!isFunctionLiteral(mod, node)) continue;
    if (!isDefinitionCallback(mod, node as FnNode)) continue;
    return readsUndeclared(mod, variable) ? undefined : variable.initializer;
  }
  return undefined;
}

/**
 * A const local of an `api.query()` callback that holds a property path of a value from
 * around the call: `const n = settings.limit`, `const { limit } = settings.page`, `const {
 * page: { limit } } = settings`, `const { page } = settings` (then `page.limit`). Its value
 * is that path of the initializer, which is known where the call is made: `text` is how
 * to compute it there. Patterns with defaults, rest elements, computed keys or array
 * patterns are not followed.
 */
export function adhocLocal(mod: ModuleAnalysis, declaration: Ast.Node, callback: FnNode): { initializer: Ast.Expression; path: readonly string[]; text: string } | undefined {
  const k = mod.kind;
  const path: string[] = [];
  let node: Ast.Node = declaration;
  while (node.kind === k.BindingElement) {
    const element = node as Ast.BindingElement;
    if (element.dotDotDotToken || element.initializer || element.parent?.kind !== k.ObjectBindingPattern) return undefined;
    const key = nameOfProperty(mod, element.propertyName ?? element.name);
    if (key === undefined || (element.propertyName && element.propertyName.kind === k.ComputedPropertyName)) return undefined;
    path.unshift(key);
    node = element.parent.parent!;
  }
  if (node.kind !== k.VariableDeclaration || !within(node, callback)) return undefined;
  const variable = node as Ast.VariableDeclaration;
  if (!variable.initializer || !isConstName(mod, variable.name)) return undefined;
  // Declared in the callback itself, not in a function inside it, which may run at any time.
  let owner: Ast.Node | undefined = variable.parent;
  while (owner && !isFunctionBoundary(mod, owner)) owner = owner.parent;
  if (!owner || !same(owner, callback) || readsUndeclared(mod, variable)) return undefined;
  const initializer = variable.initializer;
  const inner = hoistText(mod, initializer);
  const base = /^[\w$.]+$/.test(inner) ? inner : `(${inner})`;
  const plain = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name);
  return { initializer, path, text: base + path.map((key) => (plain(key) ? `.${key}` : `[${JSON.stringify(key)}]`)).join('') };
}

/** Whether a parameter has a default value, its own or one inside its destructuring. */
export function hasDefaults(mod: ModuleAnalysis, parameter: Ast.ParameterDeclaration): boolean {
  const k = mod.kind;
  if (parameter.initializer) return true;
  const visit = (node: Ast.Node): boolean => {
    if (node.kind !== k.ObjectBindingPattern && node.kind !== k.ArrayBindingPattern) return false;
    return (node as Ast.ObjectBindingPattern).elements.some((element) =>
      element.kind === k.BindingElement && (!!(element as Ast.BindingElement).initializer || visit((element as Ast.BindingElement).name!)));
  };
  return visit(parameter.name);
}

/**
 * What a name bound by a page parameter is called in the function computing a page's
 * variables (see `queryEdit`): it takes the parameter as `$tactiql_param`, so that
 * a value of the component with the same name is not shadowed there. The second
 * function's parameter is the same value. Undefined for any other name.
 */
export function pageParamText(mod: ModuleAnalysis, identifier: Ast.Node): string | undefined {
  const k = mod.kind;
  const declaration = declarationOf(mod, identifier);
  if (!declaration || (declaration.kind !== k.Parameter && declaration.kind !== k.BindingElement)) return undefined;
  let parameter: Ast.Node | undefined = declaration;
  while (parameter && parameter.kind !== k.Parameter) parameter = parameter.parent;
  const pages = parameter?.parent && pagesOf(mod, parameter.parent);
  if (!pages?.meta.param) return undefined;
  const own = pages.role === 0 ? pages.meta.param : pages.meta.next?.parameters[1];
  if (!own || !same(own, parameter)) return undefined;
  if (own.name.kind === k.Identifier) return bindingOf(mod, PAGE_PARAM);
  if (pages.role === 1) mod.nextBound.add(pages.meta);
  return bindingOf(mod, `${pages.role === 0 ? '$tactiql_p_' : '$tactiql_n_'}${(identifier as Ast.Identifier).text}`);
}

/** Edits that rename the names a page parameter binds within a range (see `pageParamText`). */
export function pageParamEdits(mod: ModuleAnalysis, root: Ast.Node): Edit[] {
  const k = mod.kind;
  const edits: Edit[] = [];
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.Identifier) {
      const parent = node.parent;
      // Property names are not references: `p.offset`, `{ offset: 1 }`, `{ offset: x } = ...`.
      if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
      if (parent?.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).name, node)) return;
      if (parent?.kind === k.BindingElement && (parent as Ast.BindingElement).propertyName && same((parent as Ast.BindingElement).propertyName!, node)) return;
      let renamed = pageParamText(mod, node);
      if (renamed === undefined) {
        // A const local of a definition, computed from its argument: evaluated in its place.
        const declaration = parent?.kind === k.VariableDeclaration || parent?.kind === k.BindingElement && same((parent as Ast.BindingElement).name, node)
          ? undefined : declarationOf(mod, node);
        const initializer = declaration && !within(declaration, root) ? argumentLocal(mod, declaration) : undefined;
        // A const local of an `api.query()` callback read from a value around the call: the same, as a path of it.
        const callback = !initializer && declaration && !within(declaration, root) ? adhocCallbackAround(mod, declaration) : undefined;
        const local = callback && adhocLocal(mod, declaration!, callback);
        if (!initializer && !local) return;
        renamed = initializer ? `(${hoistText(mod, initializer)})` : /^[\w$.]+$/.test(local!.text) ? local!.text : `(${local!.text})`;
      }
      const start = node.getStart(mod.sourceFile);
      const text = (node as Ast.Identifier).text;
      // `{ offset }` keeps its key: `{ offset: $tactiql_param }`.
      const shorthand = parent && !same(node, root) && (parent.kind === k.ShorthandPropertyAssignment ||
        (parent.kind === k.BindingElement && !(parent as Ast.BindingElement).propertyName &&
          !(parent as Ast.BindingElement).dotDotDotToken && parent.parent?.kind === k.ObjectBindingPattern));
      edits.push({ start, end: node.end, text: shorthand ? `${text}: ${renamed}` : renamed });
      return;
    }
    node.forEachChild(visit);
  };
  visit(root);
  return edits;
}

/** Whether an expression reads `this` (outside functions in it that have their own). */
export function thisIn(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const k = mod.kind;
  let found = false;
  const visit = (node: Ast.Node) => {
    if (found) return;
    if (node.kind === k.ThisKeyword) found = true;
    else if (node.kind !== k.FunctionExpression && node.kind !== k.FunctionDeclaration && node.kind !== k.ClassDeclaration && node.kind !== k.ClassExpression) node.forEachChild(visit);
  };
  visit(expression);
  return found;
}

/** The `api.query()` callback a node is declared in, directly. */
function adhocCallbackAround(mod: ModuleAnalysis, node: Ast.Node): FnNode | undefined {
  let owner: Ast.Node | undefined = node.parent;
  while (owner && !isFunctionBoundary(mod, owner)) owner = owner.parent;
  if (!owner || !isFunctionLiteral(mod, owner)) return undefined;
  let call: Ast.Node = owner;
  while (call.parent && isWrapper(mod, call.parent)) call = call.parent;
  if (call.parent?.kind !== mod.kind.CallExpression) return undefined;
  const operation = operationFor(mod, call.parent as Ast.CallExpression);
  const pages = operation && mod.operationMeta.get(operation)?.pages;
  return pages?.kind === 'adhoc' && same(pages.page, owner) ? (owner as FnNode) : undefined;
}

/** Source text of an expression evaluated where a page's variables are computed. */
export function hoistText(mod: ModuleAnalysis, expression: Ast.Node): string {
  const edits = pageParamEdits(mod, expression);
  if (!edits.length) return textOf(mod, expression);
  return textWithEdits(mod, expression.getStart(mod.sourceFile), expression.end, edits);
}

/** A function literal passed to an array method (`todos.map(...)`), which runs it right away. */
export function isArrayCallback(mod: ModuleAnalysis, fn: Ast.Node): boolean {
  const parent = fn.parent;
  if (!isFunctionLiteral(mod, fn) || !parent || parent.kind !== mod.kind.CallExpression) return false;
  const call = parent as Ast.CallExpression;
  const member = calleeMember(mod, call.expression);
  if (!member || !call.arguments.some((arg) => same(arg, fn))) return false;
  const receiver = mod.checker.getNonNullableType(typeAt(mod, member.receiver));
  return mod.facts.isList(receiver);
}

export function addVariable(mod: ModuleAnalysis, operation: OperationIR, hint: string, type: string, expr: string, node?: Ast.Node, fallback?: string): string {
  // A value written in a mutation's arguments runs exactly once where it is written,
  // so two equal texts (`uuid()`) are still two values.
  const inPlace = !!node && isInPlace(mod, node, operation);
  const existing =
    !inPlace && operation.variables.find((variable) => variable.expr === expr && variable.type === type && variable.default === fallback);
  if (existing) return existing.name;
  const base = graphqlName(hint);
  let name = base;
  for (let suffix = 2; operation.variables.some((variable) => variable.name === name); suffix++) {
    name = `${base}_${suffix}`;
  }
  const variable: VariableDef = fallback === undefined ? { name, type, expr } : { name, type, expr, default: fallback };
  operation.variables.push(variable);
  if (node) mod.variableNodes.set(variable, node);
  if (inPlace) mod.inPlace.set(variable, node!);
  return name;
}

