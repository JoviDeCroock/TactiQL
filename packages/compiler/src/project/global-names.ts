/** Which files declare something every module sees (`declare global`, `declare module 'x'`) that can be of a type of theirs. */
import type { Ast } from '../checker/backend.ts';

/**
 * Whether what a file declares for other modules can say a type the file imports or declares: `declare global { var shown:
 * Todo; }` with Todo imported, and not `interface Window { events: unknown[] }`. By name alone, so a member that has the
 * name of an import counts too. A script's declarations all do: it has no imports to tell them by.
 */
export function declaresItsTypes(k: typeof Ast.SyntaxKind, source: Ast.SourceFile): boolean {
  if (!source.externalModuleIndicator) return true;
  const own = new Set<string>();
  const seen: Ast.Node[] = [];
  const names = (node: Ast.Node): void => {
    if (node.kind === k.Identifier) own.add((node as Ast.Identifier).text);
    node.forEachChild(names);
  };
  for (const statement of source.statements) {
    if (statement.kind === k.ModuleDeclaration && forOthers(k, statement as Ast.ModuleDeclaration)) seen.push(statement);
    else if (statement.kind === k.ImportDeclaration || statement.kind === k.ImportEqualsDeclaration) names(statement);
    else if (statement.kind === k.VariableStatement) for (const { name } of (statement as Ast.VariableStatement).declarationList.declarations) names(name);
    else {
      const { name } = statement as Ast.Node & { readonly name?: Ast.Node };
      if (name) names(name);
    }
  }
  const says = (node: Ast.Node): boolean =>
    node.kind === k.ImportType || node.kind === k.ImportDeclaration || node.kind === k.ImportEqualsDeclaration ||
    (node.kind === k.Identifier && own.has((node as Ast.Identifier).text)) || !!node.forEachChild((child) => says(child) || undefined);
  return seen.some(says);
}

/** `declare global` and `declare module 'x'`, not a namespace. */
function forOthers(k: typeof Ast.SyntaxKind, { name }: Ast.ModuleDeclaration): boolean {
  return name.kind === k.StringLiteral || (name.kind === k.Identifier && (name as Ast.Identifier).text === 'global');
}
