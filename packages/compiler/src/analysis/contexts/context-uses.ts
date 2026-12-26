/**
 * Uses of a context that cannot be followed: defaults, namespaces, contexts handed on.
 */
import type { DataContext, Returned } from '../analysis-results.ts';
import type { Ast } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { dataContextOf } from './context-shapes.ts';
import { declarationOf, prefetchSymbols, primitiveOnly } from '../checker-access.ts';
import { contextHook } from '../ambient-values.ts';
import { isNullish, literalMember } from './context-readers.ts';
import { isEmptyCollection, isEmptyLiteral } from '../resolution/traced-values.ts';

/**
 * TACTIQL1139 for the data contexts of this module: a default value holding schema data,
 * and a context used other than read with a hook or `<Ctx.Consumer>` or provided in JSX,
 * which may provide it out of sight.
 */
export function checkContextUses(mod: ModuleAnalysis): void {
  const k = mod.kind;
  const contexts = new Map<string, DataContext>();
  const maybeContext = (initializer: Ast.Node | undefined) => {
    const node = initializer && skipOuter(mod, initializer);
    if (node?.kind !== k.CallExpression) return false;
    const callee = skipOuter(mod, (node as Ast.CallExpression).expression);
    const name = callee.kind === k.Identifier ? (callee as Ast.Identifier).text
      : callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
      : undefined;
    return name === 'createContext';
  };
  const locals: Ast.Identifier[] = [];
  const namespaces = new Set<string>();
  for (const statement of mod.sourceFile.statements) {
    if (statement.kind === k.VariableStatement) {
      for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
        if (!maybeContext(declaration.initializer)) continue;
        const context = dataContextOf(mod, declaration);
        if (!context) continue;
        contexts.set(context.name, context);
        checkContextDefault(mod, context);
      }
    } else if (statement.kind === k.ImportDeclaration) {
      const clause = (statement as Ast.ImportDeclaration).importClause;
      if (!clause) continue;
      if (clause.name) locals.push(clause.name);
      const bindings = clause.namedBindings;
      if (bindings?.kind === k.NamedImports) for (const element of (bindings as Ast.NamedImports).elements) if (!element.isTypeOnly) locals.push(element.name);
      if (bindings?.kind === k.NamespaceImport) namespaces.add((bindings as Ast.NamespaceImport).name.text);
    }
  }
  if (namespaces.size) checkContextsThroughNamespaces(mod, namespaces, maybeContext);
  if (locals.length) {
    prefetchSymbols(mod, locals);
    for (const local of locals) {
      const declaration = declarationOf(mod, local);
      if (declaration?.kind !== k.VariableDeclaration || !maybeContext((declaration as Ast.VariableDeclaration).initializer)) continue;
      const context = dataContextOf(mod, declaration as Ast.VariableDeclaration);
      if (context) contexts.set(local.text, context);
    }
  }
  if (!contexts.size) return;
  const visit = (node: Ast.Node) => {
    if (node.kind === k.Identifier && contexts.has((node as Ast.Identifier).text)) {
      const context = contexts.get((node as Ast.Identifier).text)!;
      if (!isContextUse(mod, node) && same(declarationOf(mod, node), context.declaration)) {
        const name = (node as Ast.Identifier).text;
        reportAt(mod, 'error', codes.contextData, node,
          `"${name}" is used here as a value, so ${context.name} may be provided where the compiler cannot see it, with data no query ` +
          `selected for its readers. Provide it in JSX (<${name}.Provider value={...}> or <${name} value={...}>) and read it with ` +
          `useContext(${name}), use(${name}) or <${name}.Consumer>.`, { recipe: 'provide-read-context' });
      }
    }
    node.forEachChild(visit);
  };
  mod.sourceFile.forEachChild(visit);
}

/**
 * TACTIQL1139 for a data context reached through a namespace import (`<Ctx.Viewer.Provider>`,
 * `Ctx.Viewer` as a value): providers and readers are found by the context's name, so one
 * written this way would give its readers data no query selected for them.
 */
function checkContextsThroughNamespaces(mod: ModuleAnalysis, namespaces: ReadonlySet<string>, maybeContext: (initializer: Ast.Node | undefined) => boolean): void {
  const k = mod.kind;
  const members: Ast.PropertyAccessExpression[] = [];
  const visit = (node: Ast.Node) => {
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      if (access.expression.kind === k.Identifier && namespaces.has((access.expression as Ast.Identifier).text)) {
        // An element is reported once, at its opening tag.
        let tag: Ast.Node = access;
        while (tag.parent.kind === k.PropertyAccessExpression) tag = tag.parent;
        if (tag.parent.kind !== k.JsxClosingElement) members.push(access);
      }
    }
    node.forEachChild(visit);
  };
  mod.sourceFile.forEachChild(visit);
  if (!members.length) return;
  prefetchSymbols(mod, members.map((access) => access.name));
  for (const access of members) {
    const declaration = declarationOf(mod, access.name);
    if (declaration?.kind !== k.VariableDeclaration || !maybeContext((declaration as Ast.VariableDeclaration).initializer)) continue;
    const context = dataContextOf(mod, declaration as Ast.VariableDeclaration);
    if (!context) continue;
    const name = access.name.text;
    reportAt(mod, 'error', codes.contextData, access,
      `"${textOf(mod, access)}" reaches ${context.name} through a namespace import, where the compiler does not look for its providers and ` +
      `readers: what is provided this way holds data no query selected for the readers. Import the context by its name ` +
      `(import { ${name} } from ...) and write <${name}.Provider value={...}>, <${name} value={...}>, useContext(${name}).`, { recipe: 'import-by-name' });
  }
}

/** Whether a reference to a data context reads or provides it where the compiler sees it. */
function isContextUse(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const parent = node.parent;
  switch (parent.kind) {
    case k.ImportSpecifier:
    case k.ImportClause:
    case k.ExportSpecifier:
    case k.NamespaceImport:
    case k.ExportAssignment:
    case k.TypeQuery:
    case k.QualifiedName:
      return true;
    case k.VariableDeclaration:
      return (parent as Ast.VariableDeclaration).name === node;
    case k.JsxOpeningElement:
    case k.JsxSelfClosingElement:
    case k.JsxClosingElement:
      return (parent as Ast.JsxOpeningElement).tagName === node;
    case k.PropertyAccessExpression: {
      const access = parent as Ast.PropertyAccessExpression;
      if (access.expression !== node) return true;
      const member = access.name.text;
      if (member === 'displayName') return true;
      const element = access.parent;
      return (member === 'Provider' || member === 'Consumer') &&
        (element.kind === k.JsxOpeningElement || element.kind === k.JsxSelfClosingElement || element.kind === k.JsxClosingElement) &&
        (element as Ast.JsxOpeningElement).tagName === access;
    }
    case k.CallExpression: {
      const call = parent as Ast.CallExpression;
      return call.arguments.length === 1 && call.arguments[0] === node && !!contextHook(mod, call);
    }
    default:
      return false;
  }
}

/** TACTIQL1139 at a default value that holds schema data: no query selects anything for it. */
function checkContextDefault(mod: ModuleAnalysis, context: DataContext): void {
  const call = skipOuter(mod, context.declaration.initializer!) as Ast.CallExpression;
  const value = call.arguments[0];
  if (!value) return;
  const offending = (items: readonly Returned[], node: Ast.Node, path: readonly string[]): { node: Ast.Node; path: readonly string[] } | undefined => {
    // Judged by what is written: `[]`, `{}`, `new Map()`, a string or a number hold nothing, whatever their type says.
    if (isNullish(mod, node) || isEmptyLiteral(mod, node) || isEmptyCollection(mod, node) || primitiveOnly(mod, skipOuter(mod, node))) return undefined;
    for (const item of items) {
      if (item.kind === 'query') return { node, path };
      if (item.kind !== 'object') continue;
      const literal = skipOuter(mod, node);
      if (literal.kind !== mod.kind.ObjectLiteralExpression) return { node, path };
      if ((literal as Ast.ObjectLiteralExpression).properties.some((property) => property.kind === mod.kind.SpreadAssignment)) return { node, path };
      for (const [member, nested] of item.members) {
        const written = literalMember(mod, literal, member);
        const found = written && offending(nested, written, [...path, member]);
        if (found) return found;
      }
    }
    return undefined;
  };
  const found = offending(context.shape, value, []);
  if (!found) return;
  const where = found.path.length ? ` at "${found.path.join('.')}"` : '';
  reportAt(mod, 'error', codes.contextData, found.node,
    `The default value of ${context.name} holds schema data${where}, which no query selects anything for: a reader outside every ` +
    'provider would read fields that were never fetched. Make it null or undefined there; readers outside a provider then read nothing.', { recipe: 'give-context-default' });
}

