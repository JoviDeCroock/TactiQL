/**
 * Values picked out of a list or object of the project's by a key or a method, imported registries, and dynamic
 * loaders.
 */
import type { PropertyValues } from '../analysis-types.ts';
import { ELEMENT, PICKED_ELEMENT } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { ARRAY_MUTATORS, isExternalPath, OBJECT_MUTATORS, REFLECT_MUTATORS } from '../builtins.ts';
import { same } from '../../shared/node-keys.ts';
import { HeldValues } from './held-values.ts';

export abstract class PickedValues extends HeldValues {
  private variableNames = new Map<Ast.VariableDeclaration, Ast.Node[] | undefined>();

  /**
   * The values an expression may pick out of a list or an object written out in the
   * project: `columns[i]` (any element), `cellByKey[key]` (each property its key may
   * name), `columns.find(...)`, `columns.at(-1)`, `config.columns`. Undefined when it
   * picks nothing such.
   */
  protected pickedValues(node: Ast.Node, depth: number): PropertyValues | undefined {
    const k = this.kind;
    if (depth > 8) return undefined;
    if (node.kind === k.ElementAccessExpression) {
      const access = node as Ast.ElementAccessExpression;
      const receiver = this.skipOuter(access.expression);
      if (this.isListValue(receiver)) return this.propertyValues(receiver, ELEMENT, depth + 1);
      const keys = this.keysOf(access.argumentExpression, node, false);
      if (!keys) return this.objectValues(receiver, depth + 1);
      let state: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
      for (const key of keys) {
        const found = this.propertyValues(receiver, key, depth + 1);
        state = { values: [...state.values, ...found.values], params: [...state.params, ...found.params], unknown: state.unknown ?? found.unknown, definite: false };
      }
      return state;
    }
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      return this.propertyValues(access.expression, access.name.text, depth + 1);
    }
    if (node.kind === k.CallExpression) {
      const member = this.calleeMember((node as Ast.CallExpression).expression);
      if (member?.name && PICKED_ELEMENT.has(member.name) && this.isListValue(member.receiver)) return this.propertyValues(member.receiver, ELEMENT, depth + 1);
      // `byName.get(kind)` of a Map written out here.
      const [key, ...more] = (node as Ast.CallExpression).arguments;
      if (member?.name === 'get' && key && !more.length) return this.mapValues(member.receiver, key);
    }
    return undefined;
  }

  /**
   * The literal a `const` of another module of the project holds, when it is a list or an
   * object written out there (`export const columns: Column<Todo>[] = [{ cell: ... }]`)
   * that neither that module nor this one adds to: a registry of functions, followed
   * like one written in this module.
   */
  protected importedRegistry(declaration: Ast.Node): Ast.Node | undefined {
    const literal = this.importedLiteral(declaration);
    return literal && !this.host.listWriter(declaration as Ast.VariableDeclaration) ? literal : undefined;
  }

  /** The list or object literal a `const` of another module of the project holds, whether or not code changes or hands it on. */
  protected importedLiteral(declaration: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (declaration.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    const file = variable.getSourceFile().fileName;
    if (file === this.file || isExternalPath(file) || !variable.initializer || !this.isConstName(variable.name)) return undefined;
    const literal = this.skipOuter(variable.initializer);
    return literal.kind === k.ArrayLiteralExpression || literal.kind === k.ObjectLiteralExpression ? literal : undefined;
  }

  /**
   * The expressions of this module that name a module-level variable of the project: its
   * own name where it is declared; elsewhere the names it is imported under (`import {
   * columns as cols }`, through re-exports too) and `ns.columns` of a namespace import.
   * Undefined when the compiler cannot tell.
   */
  protected namesOf(variable: Ast.VariableDeclaration): Ast.Node[] | undefined {
    if (!this.variableNames.has(variable)) this.variableNames.set(variable, this.findVariableNames(variable));
    return this.variableNames.get(variable);
  }

  private findVariableNames(variable: Ast.VariableDeclaration): Ast.Node[] | undefined {
    const k = this.kind;
    const referencesTo = (name: Ast.Node): Ast.Node[] | undefined => {
      const symbol = this.symbolAt(name);
      if (!symbol) return undefined;
      return this.referencesTo(symbol).flatMap((handle) => {
        const reference = handle.resolve();
        return reference && !same(reference, name) ? [reference] : [];
      });
    };
    if (variable.getSourceFile().fileName === this.file) return referencesTo(variable.name);
    const named: Ast.Node[] = [];
    const namespaces: Ast.Node[] = [];
    for (const statement of this.sourceFile.statements) {
      if (statement.kind === k.ImportEqualsDeclaration) namespaces.push((statement as Ast.ImportEqualsDeclaration).name);
      if (statement.kind !== k.ImportDeclaration) continue;
      const clause = (statement as Ast.ImportDeclaration).importClause;
      if (!clause) continue;
      if (clause.name) named.push(clause.name);
      const bindings = clause.namedBindings;
      if (bindings?.kind === k.NamespaceImport) namespaces.push((bindings as Ast.NamespaceImport).name);
      else if (bindings?.kind === k.NamedImports) for (const element of (bindings as Ast.NamedImports).elements) named.push(element.name);
    }
    this.prefetchSymbols([...named, ...namespaces]);
    const out: Ast.Node[] = [];
    for (const name of named) {
      if (!same(this.declarationOf(name), variable)) continue;
      const found = referencesTo(name);
      if (!found) return undefined;
      out.push(...found);
    }
    for (const name of namespaces) {
      for (const reference of referencesTo(name) ?? []) {
        const parent = reference.parent;
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, reference) &&
            same(this.declarationOf((parent as Ast.PropertyAccessExpression).name), variable)) out.push(parent);
      }
    }
    return out;
  }

  /** Why a list or object of functions is not followed: where it is changed, or handed on where the compiler does not follow it (see `unreadUse`). */
  protected changedAt(name: string, writer: Ast.Node, items: boolean): string {
    const at = `${this.host.position(writer)} (\`${this.foreignText(writer)}\`)`;
    const held = items ? 'the functions its items hold' : 'the functions it holds';
    return this.changes(writer)
      ? `"${name}" is changed at ${at}, so ${held} are not all written where it is declared`
      : `"${name}" is handed on at ${at}, where the compiler does not follow what is done with it (it follows members read or called, ` +
        `array methods that do not change it, for…of, a const for it or its items, and functions of the project that only read it), so ${held} ` +
        'may not all be the ones written where it is declared';
  }

  /** Whether a node `unreadUse` names writes what it is given: an assignment, update or `delete`, a method or built-in that changes its argument, a load of the module. */
  private changes(node: Ast.Node): boolean {
    const k = this.kind;
    if (this.isAssignment(node) || node.kind === k.DeleteExpression || node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression) return true;
    // `list.push` taken to be called later (`list.push.apply(list, [x])`).
    if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      const name = this.calleeMember(node)?.name;
      return name !== undefined && ARRAY_MUTATORS.has(name);
    }
    if (node.kind !== k.CallExpression) return false;
    const callee = this.skipOuter((node as Ast.CallExpression).expression);
    if (callee.kind === k.ImportKeyword || (callee.kind === k.Identifier && (callee as Ast.Identifier).text === 'require')) return true;
    const member = this.calleeMember(callee);
    // `Array.prototype.push.call(list, x)`.
    if ((member?.name === 'call' || member?.name === 'apply') && member.receiver && this.changes(member.receiver)) return true;
    const owner = member?.receiver && this.skipOuter(member.receiver);
    const builtin = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
    return !!member?.name && (ARRAY_MUTATORS.has(member.name) || (builtin === 'Object' && OBJECT_MUTATORS.has(member.name)) ||
      (builtin === 'Reflect' && REFLECT_MUTATORS.has(member.name)));
  }

  /** Where this module may change a `const` list or object of the project (see `listWrite`). */
  writesList(variable: Ast.VariableDeclaration): Ast.Node | undefined {
    return this.listWrite(variable);
  }

  /** The first `import()` or `require()` call of this module that loads `file`, for `Host.listWriter`. */
  dynamicLoadOf(file: string): Ast.Node | undefined {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const callee = this.skipOuter(call.expression);
        const loads = callee.kind === k.ImportKeyword || (callee.kind === k.Identifier && (callee as Ast.Identifier).text === 'require');
        const specifier = loads ? call.arguments[0] : undefined;
        if (specifier) {
          const target = this.symbolAt(specifier)?.declarations.some((handle) => handle.resolve()?.getSourceFile().fileName === file);
          // A specifier the checker does not resolve (computed, `require` of a variable): it may be this module.
          if (target || (specifier.kind !== k.StringLiteral && specifier.kind !== k.NoSubstitutionTemplateLiteral)) found = call;
        }
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    return found;
  }
}
