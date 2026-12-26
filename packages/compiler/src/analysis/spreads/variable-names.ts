/** The expressions of a module that name a variable of the project, also through a namespace (`import * as cells`). */
import type { Ast, Sync } from '../../checker/backend.ts';
import { same } from '../../shared/node-keys.ts';
import { exportedAs } from '../ambient-values.ts';
import { isExternalPath } from '../builtins.ts';
import { isConstName } from '../bindings/assignments.ts';
import { declarationOf, prefetchSymbols, symbolAt, symbolReferences, typeAt } from '../checker-access.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { calleeMember, isWrapper } from '../syntax-helpers.ts';

/**
 * The expressions of this module that name a module-level variable of the project: its own name where it is declared;
 * elsewhere the names it is imported under (`import { columns as cols }`, through re-exports too) and `ns.columns` of a
 * namespace that has it, imported as one or by a name a barrel gives it. A namespace handed on whole (`fill(ns)`) counts as
 * one: what is done with it there is done with the variable. Undefined when the compiler cannot tell.
 */
export function namesOf(mod: ModuleAnalysis, variable: Ast.VariableDeclaration): Ast.Node[] | undefined {
  if (!mod.variableNames.has(variable)) mod.variableNames.set(variable, findVariableNames(mod, variable));
  return mod.variableNames.get(variable);
}

/** Every use of a name, but the name itself. Undefined when it has no symbol. */
function referencesTo(mod: ModuleAnalysis, name: Ast.Node): Ast.Node[] | undefined {
  const symbol = symbolAt(mod, name);
  return symbol && symbolReferences(mod, symbol).flatMap((handle) => {
    const reference = handle.resolve();
    return reference && !same(reference, name) ? [reference] : [];
  });
}

function findVariableNames(mod: ModuleAnalysis, variable: Ast.VariableDeclaration): Ast.Node[] | undefined {
  const k = mod.kind;
  if (variable.getSourceFile().fileName === mod.file) return referencesTo(mod, variable.name);
  const names: Ast.Node[] = [];
  for (const statement of mod.sourceFile.statements) {
    if (statement.kind === k.ImportEqualsDeclaration) names.push((statement as Ast.ImportEqualsDeclaration).name);
    if (statement.kind !== k.ImportDeclaration) continue;
    const clause = (statement as Ast.ImportDeclaration).importClause;
    if (!clause) continue;
    if (clause.name) names.push(clause.name);
    const bindings = clause.namedBindings;
    if (bindings?.kind === k.NamespaceImport) names.push((bindings as Ast.NamespaceImport).name);
    else if (bindings?.kind === k.NamedImports) for (const element of (bindings as Ast.NamedImports).elements) names.push(element.name);
  }
  prefetchSymbols(mod, names);
  const out: Ast.Node[] = [];
  for (const name of names) {
    const declared = declarationOf(mod, name);
    if (same(declared, variable)) {
      const found = referencesTo(mod, name);
      if (!found) return undefined;
      out.push(...found);
    } else if (isProjectModule(mod, declared)) {
      for (const reference of referencesTo(mod, name) ?? []) throughNamespace(mod, variable, reference, out, 0);
    }
  }
  return out;
}

/** Whether a declaration is a module of the project as a whole: what a namespace names. */
function isProjectModule(mod: ModuleAnalysis, declaration: Ast.Node | undefined): declaration is Ast.SourceFile {
  return declaration?.kind === mod.kind.SourceFile && !isExternalPath((declaration as Ast.SourceFile).fileName);
}

/** What a property of a namespace is declared as (`undefined` for one it has not). */
function memberDeclared(mod: ModuleAnalysis, namespace: Ast.Node, name: string): Ast.Node | undefined {
  const symbol = mod.facts.propertySymbol(typeAt(mod, namespace), name);
  return symbol && declaredBy(mod, symbol);
}

function declaredBy(mod: ModuleAnalysis, symbol: Sync.Symbol): Ast.Node | undefined {
  const target = symbol.flags & mod.host.backend.sync.SymbolFlags.Alias ? mod.facts.aliased(symbol) : symbol;
  return (target.valueDeclaration ?? target.declarations[0])?.resolve();
}

/** Whether a namespace has the variable, itself or in a namespace it has (`export * as cells`). */
function hasVariable(mod: ModuleAnalysis, namespace: Ast.Node, variable: Ast.VariableDeclaration): boolean {
  const seen = new Set<string>();
  const has = (type: Sync.Type): boolean => mod.checker.getPropertiesOfType(type).some((symbol) => {
    const declared = declaredBy(mod, symbol);
    if (same(declared, variable)) return true;
    if (!isProjectModule(mod, declared) || seen.has(declared.fileName)) return false;
    seen.add(declared.fileName);
    return has(mod.checker.getTypeOfSymbolAtLocation(symbol, namespace));
  });
  return has(typeAt(mod, namespace));
}

/** Adds what of one use of a namespace names the variable: `ns.columns`, a name a pattern binds to it, or the namespace, handed on whole. */
function throughNamespace(mod: ModuleAnalysis, variable: Ast.VariableDeclaration, namespace: Ast.Node, out: Ast.Node[], depth: number): void {
  const k = mod.kind;
  let node = namespace;
  while (node.parent && isWrapper(mod, node.parent)) node = node.parent;
  const { parent } = node;
  switch (parent?.kind) {
    // An export of it, and a name in a type (`typeof ns.columns`, `ns.Column`): what an importer does with it is found there.
    case undefined:
    case k.ExportSpecifier:
    case k.ExportAssignment:
    case k.TypeQuery:
    case k.QualifiedName:
    case k.TypeReference:
    case k.ExpressionStatement:
      return;
    case k.PropertyAccessExpression:
    case k.ElementAccessExpression: {
      if (!same((parent as Ast.PropertyAccessExpression).expression, node)) return;
      const name = calleeMember(mod, parent)?.name;
      if (name === undefined) break;
      const declared = memberDeclared(mod, namespace, name);
      if (same(declared, variable)) out.push(parent);
      else if (isProjectModule(mod, declared) && depth < 8) throughNamespace(mod, variable, parent, out, depth + 1);
      return;
    }
    case k.VariableDeclaration: {
      const { name } = parent as Ast.VariableDeclaration;
      // (`export const all = ns`: other modules name the variable through that.)
      if (!isConstName(mod, name) || (name.kind === k.Identifier && exportedAs(mod, parent as Ast.VariableDeclaration) !== undefined)) break;
      const bound = boundTo(mod, namespace, name, variable);
      if (!bound || depth >= 8) break;
      for (const each of bound.names) out.push(...referencesTo(mod, each) ?? [each]);
      for (const each of bound.namespaces) for (const reference of referencesTo(mod, each) ?? []) throughNamespace(mod, variable, reference, out, depth + 1);
      return;
    }
  }
  if (hasVariable(mod, namespace, variable)) out.push(parent?.kind === k.ElementAccessExpression ? parent : namespace);
}

/** The names a `const` binds of a namespace: to the variable, and to a namespace. Undefined where the pattern does not say. */
function boundTo(mod: ModuleAnalysis, namespace: Ast.Node, name: Ast.Node, variable: Ast.VariableDeclaration): { names: Ast.Node[]; namespaces: Ast.Node[] } | undefined {
  const k = mod.kind;
  if (name.kind === k.Identifier) return { names: [], namespaces: [name] };
  if (name.kind !== k.ObjectBindingPattern) return undefined;
  const out: { names: Ast.Node[]; namespaces: Ast.Node[] } = { names: [], namespaces: [] };
  for (const element of (name as Ast.ObjectBindingPattern).elements) {
    const key = element.dotDotDotToken || !element.name ? undefined : nameOfProperty(mod, element.propertyName ?? element.name);
    if (key === undefined) return undefined;
    const declared = memberDeclared(mod, namespace, key);
    const named = same(declared, variable) ? out.names : isProjectModule(mod, declared) ? out.namespaces : undefined;
    if (named && element.name!.kind !== k.Identifier) return undefined;
    named?.push(element.name!);
  }
  return out;
}
