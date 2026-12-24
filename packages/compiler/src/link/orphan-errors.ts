/**
 * Where the errors a check found already are, and the code a function is connected to by a name, for `orphanReads`: one
 * said there covers a function whose reads are in no query.
 */
import type { Ast } from '../checker/backend.ts';
import type { Compiler } from '../compiler/compiler.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { boundWithin, declaredNames, identifiersNamed, leftmost, namesIn, statementAt, topStatement } from './orphan-names.ts';

/**
 * The statements (at the top level) of some modules that hold an error or a place it relates to, what names they refer
 * to and declare. Only the modules given: a name of another module (every screen is a `Screen`) is no connection.
 */
interface ErrorStatements {
  readonly statements: ReadonlySet<Ast.Node>;
  readonly names: ReadonlySet<string>;
  readonly declared: ReadonlySet<string>;
}

export function errorStatements(compiler: Compiler, errors: readonly Diagnostic[], files: ReadonlySet<string>, byFile: Map<string, Ast.Node[]>): ErrorStatements {
  if (!byFile.size) {
    for (const error of errors) {
      if (error.code === codes.orphanReads) continue;
      for (const place of [error, ...error.related ?? []]) {
        const statement = statementAt(compiler, place);
        if (!statement) continue;
        const list = byFile.get(place.file) ?? byFile.set(place.file, []).get(place.file)!;
        if (!list.includes(statement)) list.push(statement);
      }
    }
  }
  const statements = new Set<Ast.Node>();
  const names = new Set<string>();
  const declared = new Set<string>();
  for (const file of files) {
    for (const statement of byFile.get(file) ?? []) {
      statements.add(statement);
      for (const name of namesIn(compiler, statement, boundWithin(compiler, statement))) names.add(name);
      for (const name of declaredNames(compiler, statement)) declared.add(name);
    }
  }
  return { statements, names, declared };
}

/**
 * A module, the modules it imports and those that import it. (Not every module of the project where it adds to another's
 * types, `declare module './registry'`: that connects it to those that see the type, not to what they call by a name.)
 */
export function connectedFiles(compiler: Compiler, file: string): Set<string> {
  const out = new Set([file, ...compiler.importersOf([file], false)]);
  const sources = new Set(compiler.sourceFiles());
  // The generated module and its companions (`graphql.testing.ts`), also when they are in the project's sources.
  const output = compiler.config.output;
  const stem = output.replace(/\.[cm]?tsx?$/, '');
  for (const each of compiler.callerIndexOfProgram().resolvedImportsOf(file)) {
    // A module of the project it imports, and the others that import that one (a registry changed in one module and
    // read in another); not the generated module, which every module imports.
    if (!each.target || !sources.has(each.target) || each.target === output || each.target.startsWith(`${stem}.`)) continue;
    out.add(each.target);
    for (const sibling of compiler.importersOf([each.target], false)) out.add(sibling);
  }
  return out;
}

/**
 * The statements declaring what a callee starts with: in its module, or in the project module it imports it from; and
 * the class of an instance held in a const (`const bus = new Bus()`).
 */
export function calleeDeclarations(compiler: Compiler, callee: Ast.Node): Ast.Node[] {
  const k = compiler.backend.ast.SyntaxKind;
  const out: Ast.Node[] = [];
  const find = (sourceFile: Ast.SourceFile, name: string, depth: number): void => {
    if (depth > 3) return;
    for (const id of identifiersNamed(compiler, sourceFile, name)) {
      const parent = id.parent;
      if (parent?.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).name === id) {
        out.push(topStatement(compiler, parent));
        const initializer = (parent as Ast.VariableDeclaration).initializer;
        if (initializer?.kind === k.NewExpression && (initializer as Ast.NewExpression).expression.kind === k.Identifier) {
          find(sourceFile, ((initializer as Ast.NewExpression).expression as Ast.Identifier).text, depth + 1);
        }
        return;
      }
      if ((parent?.kind === k.FunctionDeclaration || parent?.kind === k.ClassDeclaration) && (parent as Ast.FunctionDeclaration).name === id) {
        out.push(topStatement(compiler, parent));
        return;
      }
      if (parent?.kind === k.ImportSpecifier && (parent as Ast.ImportSpecifier).name === id) {
        const imported = (parent as Ast.ImportSpecifier).propertyName?.getText(sourceFile) ?? name;
        let declaration: Ast.Node | undefined = parent;
        while (declaration && declaration.kind !== k.ImportDeclaration) declaration = declaration.parent;
        const specifier = (declaration as Ast.ImportDeclaration | undefined)?.moduleSpecifier.getText(sourceFile).slice(1, -1);
        const target = compiler.callerIndexOfProgram().resolvedImportsOf(sourceFile.fileName).find((each) => each.specifier === specifier)?.target;
        const other = target && compiler.sourceFiles().includes(target) ? compiler.sourceFileOf(target) : undefined;
        if (other) find(other, imported, depth + 1);
        return;
      }
    }
  };
  const name = leftmost(compiler, callee);
  if (name) find(callee.getSourceFile(), name, 0);
  return out;
}
