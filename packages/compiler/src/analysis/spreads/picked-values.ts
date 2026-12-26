/**
 * Values picked out of a list or object of the project's by a key or a method, imported registries, and dynamic
 * loaders.
 */
import type { PropertyValues } from '../analysis-types.ts';
import { ELEMENT, PICKED_ELEMENT } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { ARRAY_MUTATORS, isExternalPath, OBJECT_MUTATORS, REFLECT_MUTATORS } from '../builtins.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, skipOuter } from '../syntax-helpers.ts';
import { isListValue } from '../resolution/member-types.ts';
import { mapValues, objectValues, propertyValues } from './held-values.ts';
import { keysOf } from '../resolution/read-keys.ts';
import { isAssignment, isConstName } from '../bindings/assignments.ts';
import { declarationOf, prefetchSymbols, symbolAt, symbolReferences } from '../checker-access.ts';
import { foreignText } from '../places/storage.ts';
import { listWrite } from './list-writes.ts';

/**
 * The values an expression may pick out of a list or an object written out in the
 * project: `columns[i]` (any element), `cellByKey[key]` (each property its key may
 * name), `columns.find(...)`, `columns.at(-1)`, `config.columns`. Undefined when it
 * picks nothing such.
 */
export function pickedValues(mod: ModuleAnalysis, node: Ast.Node, depth: number): PropertyValues | undefined {
  const k = mod.kind;
  if (depth > 8) return undefined;
  if (node.kind === k.ElementAccessExpression) {
    const access = node as Ast.ElementAccessExpression;
    const receiver = skipOuter(mod, access.expression);
    if (isListValue(mod, receiver)) return propertyValues(mod, receiver, ELEMENT, depth + 1);
    const keys = keysOf(mod, access.argumentExpression, node, false);
    if (!keys) return objectValues(mod, receiver, depth + 1);
    let state: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    for (const key of keys) {
      const found = propertyValues(mod, receiver, key, depth + 1);
      state = { values: [...state.values, ...found.values], params: [...state.params, ...found.params], unknown: state.unknown ?? found.unknown, definite: false };
    }
    return state;
  }
  if (node.kind === k.PropertyAccessExpression) {
    const access = node as Ast.PropertyAccessExpression;
    return propertyValues(mod, access.expression, access.name.text, depth + 1);
  }
  if (node.kind === k.CallExpression) {
    const member = calleeMember(mod, (node as Ast.CallExpression).expression);
    if (member?.name && PICKED_ELEMENT.has(member.name) && isListValue(mod, member.receiver)) return propertyValues(mod, member.receiver, ELEMENT, depth + 1);
    // `byName.get(kind)` of a Map written out here.
    const [key, ...more] = (node as Ast.CallExpression).arguments;
    if (member?.name === 'get' && key && !more.length) return mapValues(mod, member.receiver, key);
  }
  return undefined;
}

/**
 * The literal a `const` of another module of the project holds, when it is a list or an
 * object written out there (`export const columns: Column<Todo>[] = [{ cell: ... }]`)
 * that neither that module nor this one adds to: a registry of functions, followed
 * like one written in this module.
 */
export function importedRegistry(mod: ModuleAnalysis, declaration: Ast.Node): Ast.Node | undefined {
  const literal = importedLiteral(mod, declaration);
  return literal && !mod.host.listWriter(declaration as Ast.VariableDeclaration) ? literal : undefined;
}

/** The list or object literal a `const` of another module of the project holds, whether or not code changes or hands it on. */
export function importedLiteral(mod: ModuleAnalysis, declaration: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  if (declaration.kind !== k.VariableDeclaration) return undefined;
  const variable = declaration as Ast.VariableDeclaration;
  const file = variable.getSourceFile().fileName;
  if (file === mod.file || isExternalPath(file) || !variable.initializer || !isConstName(mod, variable.name)) return undefined;
  const literal = skipOuter(mod, variable.initializer);
  return literal.kind === k.ArrayLiteralExpression || literal.kind === k.ObjectLiteralExpression ? literal : undefined;
}

/**
 * The expressions of this module that name a module-level variable of the project: its
 * own name where it is declared; elsewhere the names it is imported under (`import {
 * columns as cols }`, through re-exports too) and `ns.columns` of a namespace import.
 * Undefined when the compiler cannot tell.
 */
export function namesOf(mod: ModuleAnalysis, variable: Ast.VariableDeclaration): Ast.Node[] | undefined {
  if (!mod.variableNames.has(variable)) mod.variableNames.set(variable, findVariableNames(mod, variable));
  return mod.variableNames.get(variable);
}

function findVariableNames(mod: ModuleAnalysis, variable: Ast.VariableDeclaration): Ast.Node[] | undefined {
  const k = mod.kind;
  const referencesTo = (name: Ast.Node): Ast.Node[] | undefined => {
    const symbol = symbolAt(mod, name);
    if (!symbol) return undefined;
    return symbolReferences(mod, symbol).flatMap((handle) => {
      const reference = handle.resolve();
      return reference && !same(reference, name) ? [reference] : [];
    });
  };
  if (variable.getSourceFile().fileName === mod.file) return referencesTo(variable.name);
  const named: Ast.Node[] = [];
  const namespaces: Ast.Node[] = [];
  for (const statement of mod.sourceFile.statements) {
    if (statement.kind === k.ImportEqualsDeclaration) namespaces.push((statement as Ast.ImportEqualsDeclaration).name);
    if (statement.kind !== k.ImportDeclaration) continue;
    const clause = (statement as Ast.ImportDeclaration).importClause;
    if (!clause) continue;
    if (clause.name) named.push(clause.name);
    const bindings = clause.namedBindings;
    if (bindings?.kind === k.NamespaceImport) namespaces.push((bindings as Ast.NamespaceImport).name);
    else if (bindings?.kind === k.NamedImports) for (const element of (bindings as Ast.NamedImports).elements) named.push(element.name);
  }
  prefetchSymbols(mod, [...named, ...namespaces]);
  const out: Ast.Node[] = [];
  for (const name of named) {
    if (!same(declarationOf(mod, name), variable)) continue;
    const found = referencesTo(name);
    if (!found) return undefined;
    out.push(...found);
  }
  for (const name of namespaces) {
    for (const reference of referencesTo(name) ?? []) {
      const parent = reference.parent;
      if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, reference) &&
          same(declarationOf(mod, (parent as Ast.PropertyAccessExpression).name), variable)) out.push(parent);
    }
  }
  return out;
}

/** Why a list or object of functions is not followed: where it is changed, or handed on where the compiler does not follow it (see `unreadUse`). */
export function changedAt(mod: ModuleAnalysis, name: string, writer: Ast.Node, items: boolean): string {
  const at = `${mod.host.position(writer)} (\`${foreignText(mod, writer)}\`)`;
  const held = items ? 'the functions its items hold' : 'the functions it holds';
  return changes(mod, writer)
    ? `"${name}" is changed at ${at}, so ${held} are not all written where it is declared`
    : `"${name}" is handed on at ${at}, where the compiler does not follow what is done with it (it follows members read or called, ` +
      `array methods that do not change it, for…of, a const for it or its items, and functions of the project that only read it), so ${held} ` +
      'may not all be the ones written where it is declared';
}

/** Whether a node `unreadUse` names writes what it is given: an assignment, update or `delete`, a method or built-in that changes its argument, a load of the module. */
function changes(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  if (isAssignment(mod, node) || node.kind === k.DeleteExpression || node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression) return true;
  // `list.push` taken to be called later (`list.push.apply(list, [x])`).
  if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
    const name = calleeMember(mod, node)?.name;
    return name !== undefined && ARRAY_MUTATORS.has(name);
  }
  if (node.kind !== k.CallExpression) return false;
  const callee = skipOuter(mod, (node as Ast.CallExpression).expression);
  if (callee.kind === k.ImportKeyword || (callee.kind === k.Identifier && (callee as Ast.Identifier).text === 'require')) return true;
  const member = calleeMember(mod, callee);
  // `Array.prototype.push.call(list, x)`.
  if ((member?.name === 'call' || member?.name === 'apply') && member.receiver && changes(mod, member.receiver)) return true;
  const owner = member?.receiver && skipOuter(mod, member.receiver);
  const builtin = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
  return !!member?.name && (ARRAY_MUTATORS.has(member.name) || (builtin === 'Object' && OBJECT_MUTATORS.has(member.name)) ||
    (builtin === 'Reflect' && REFLECT_MUTATORS.has(member.name)));
}

/** Where this module may change a `const` list or object of the project (see `listWrite`). */
export function writesList(mod: ModuleAnalysis, variable: Ast.VariableDeclaration): Ast.Node | undefined {
  return listWrite(mod, variable);
}

/** The first `import()` or `require()` call of this module that loads `file`, for `Host.listWriter`. */
export function dynamicLoadOf(mod: ModuleAnalysis, file: string): Ast.Node | undefined {
  const k = mod.kind;
  let found: Ast.Node | undefined;
  const visit = (node: Ast.Node): void => {
    if (found) return;
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const callee = skipOuter(mod, call.expression);
      const loads = callee.kind === k.ImportKeyword || (callee.kind === k.Identifier && (callee as Ast.Identifier).text === 'require');
      const specifier = loads ? call.arguments[0] : undefined;
      if (specifier) {
        const target = symbolAt(mod, specifier)?.declarations.some((handle) => handle.resolve()?.getSourceFile().fileName === file);
        // A specifier the checker does not resolve (computed, `require` of a variable): it may be this module.
        if (target || (specifier.kind !== k.StringLiteral && specifier.kind !== k.NoSubstitutionTemplateLiteral)) found = call;
      }
    }
    node.forEachChild(visit);
  };
  mod.sourceFile.forEachChild(visit);
  return found;
}

