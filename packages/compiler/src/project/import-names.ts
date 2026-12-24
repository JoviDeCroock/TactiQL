/**
 * Whether a module can name a variable another module exports, told from its import statements alone: no symbol is
 * asked for. The names the variable is exported under are known, so a module that imports none of them need not
 * resolve each of its imports. In a large app hundreds of modules write a word like `columns`; few import it.
 */
import type { Ast } from '../checker/backend.ts';

/** The names a declaration is exported under, through re-exports too. */
export interface ExportNames {
  readonly names: ReadonlySet<string>;
  /** Whether one of the modules on the way uses `export =` or `module.exports =`: what an import names is then not told by the names. */
  readonly whole: boolean;
}

/** Whether an import of `sourceFile` may be what `exported` names: by one of the names, as a default import or through a namespace. */
export function mayImport(k: typeof Ast.SyntaxKind, sourceFile: Ast.SourceFile, exported: ExportNames): boolean {
  return sourceFile.statements.some((statement) => {
    if (statement.kind === k.ImportEqualsDeclaration) return true;
    if (statement.kind !== k.ImportDeclaration) return false;
    const clause = (statement as Ast.ImportDeclaration).importClause;
    if (!clause) return false;
    if (exported.whole) return true;
    if (clause.name && exported.names.has('default')) return true;
    const bindings = clause.namedBindings;
    if (bindings?.kind === k.NamespaceImport) return true;
    return bindings?.kind === k.NamedImports &&
      (bindings as Ast.NamedImports).elements.some((element) => exported.names.has((element.propertyName ?? element.name).text));
  });
}
