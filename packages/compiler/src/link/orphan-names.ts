/**
 * What a module's statements name, declare and bind, for the backstop of a whole check (`orphanReads`).
 */
import type { Ast } from '../checker/backend.ts';
import type { Compiler } from '../compiler/compiler.ts';

/** The innermost function around a node that binds a name, as a parameter or in its body; undefined for the module. */
export function bindingScope(compiler: Compiler, node: Ast.Node, name: string): Ast.Node | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  const binds = (at: Ast.Node, fn: Ast.Node): boolean => {
    if ((at.kind === k.Parameter || at.kind === k.VariableDeclaration || at.kind === k.BindingElement || at.kind === k.FunctionDeclaration) && at !== fn) {
      const declared = (at as Ast.ParameterDeclaration).name as Ast.Node | undefined;
      if (declared?.kind === k.Identifier && (declared as Ast.Identifier).text === name) return true;
    }
    if (at !== fn && isFunction(compiler, at)) return false;
    return !!at.forEachChild((child) => binds(child, fn) || undefined);
  };
  // (A function declaration's own name is bound around it.)
  let from: Ast.Node | undefined = node;
  if (node.kind === k.FunctionDeclaration && ((node as Ast.FunctionDeclaration).name as Ast.Identifier | undefined)?.text === name) from = node.parent;
  for (; from; from = from.parent) if (isFunction(compiler, from) && binds(from, from)) return from;
  return undefined;
}

export function isFunction(compiler: Compiler, node: Ast.Node): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  return node.kind === k.FunctionDeclaration || node.kind === k.ArrowFunction || node.kind === k.FunctionExpression || node.kind === k.MethodDeclaration;
}

export function exported(compiler: Compiler, name: Ast.Identifier): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  let declaration: Ast.Node | undefined = name.parent;
  if (declaration?.kind === k.VariableDeclaration) declaration = declaration.parent?.parent;
  const modifiers = (declaration as { modifiers?: readonly Ast.Node[] } | undefined)?.modifiers;
  if (modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) return true;
  // `export { name }` further down.
  return identifiersNamed(compiler, name.getSourceFile(), name.text).some((id) => id.parent?.kind === k.ExportSpecifier);
}

export function importedAnywhere(compiler: Compiler, sourceFile: Ast.SourceFile, name: string): boolean {
  return compiler.importersOf([sourceFile.fileName]).some((file) => file !== sourceFile.fileName && (compiler.sourceTextOf(file) ?? '').includes(name));
}

export function identifiersNamed(compiler: Compiler, sourceFile: Ast.SourceFile, name: string): Ast.Identifier[] {
  const k = compiler.backend.ast.SyntaxKind;
  const out: Ast.Identifier[] = [];
  if (!sourceFile.text.includes(name)) return out;
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.Identifier && (node as Ast.Identifier).text === name) out.push(node as Ast.Identifier);
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return out;
}

/** The name a callee starts with (`bus` of `bus.on`). */
export function leftmost(compiler: Compiler, callee: Ast.Node): string | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  let node = callee;
  while (node.kind === k.PropertyAccessExpression || node.kind === k.CallExpression || node.kind === k.ElementAccessExpression) {
    node = (node as Ast.PropertyAccessExpression).expression;
  }
  return node.kind === k.Identifier ? (node as Ast.Identifier).text : undefined;
}

/** The statement of its module a place is in. */
export function statementAt(compiler: Compiler, place: { file: string; start: number }): Ast.Node | undefined {
  return compiler.sourceFileOf(place.file)?.statements.find((each) => place.start >= each.pos && place.start < each.end);
}

/** The names a statement of a module binds inside it, which are not the module's: parameters, and what its functions declare. */
export function boundWithin(compiler: Compiler, statement: Ast.Node | undefined): Set<string> {
  const k = compiler.backend.ast.SyntaxKind;
  const out = new Set<string>();
  const visit = (node: Ast.Node, inside: boolean): void => {
    if (inside && (node.kind === k.Parameter || node.kind === k.VariableDeclaration || node.kind === k.BindingElement || node.kind === k.FunctionDeclaration)) {
      const name = (node as Ast.ParameterDeclaration).name as Ast.Node | undefined;
      if (name?.kind === k.Identifier) out.add((name as Ast.Identifier).text);
    }
    const within = inside || isFunction(compiler, node) || node.kind === k.Constructor;
    node.forEachChild((child) => visit(child, within));
  };
  if (statement) visit(statement, false);
  return out;
}

/** The statement of its module (at the top level) a node is in. */
export function topStatement(compiler: Compiler, node: Ast.Node): Ast.Node {
  const k = compiler.backend.ast.SyntaxKind;
  let top = node;
  while (top.parent && top.parent.kind !== k.SourceFile) top = top.parent;
  return top;
}

/** The names a node refers to; without those of `bound`, but where one is a member's name (`column.cell`, `{ cell: f }`, `{ cell }`). */
export function namesIn(compiler: Compiler, node: Ast.Node, bound?: ReadonlySet<string>): string[] {
  const k = compiler.backend.ast.SyntaxKind;
  const out: string[] = [];
  const visit = (each: Ast.Node): void => {
    if (each.kind === k.Identifier && (!bound?.has((each as Ast.Identifier).text) || isMemberName(each))) out.push((each as Ast.Identifier).text);
    each.forEachChild(visit);
  };
  const isMemberName = (each: Ast.Node): boolean => (each.parent?.kind === k.PropertyAccessExpression || each.parent?.kind === k.PropertyAssignment ||
    each.parent?.kind === k.ShorthandPropertyAssignment) &&
    (each.parent as Ast.PropertyAccessExpression).name === each;
  visit(node);
  return out;
}

/** The names a statement of a module declares: a function's, a class's, a const's (each name of its pattern). */
export function declaredNames(compiler: Compiler, statement: Ast.Node): string[] {
  const k = compiler.backend.ast.SyntaxKind;
  if (statement.kind === k.FunctionDeclaration || statement.kind === k.ClassDeclaration) {
    const name = (statement as Ast.FunctionDeclaration).name;
    return name ? [name.text] : [];
  }
  if (statement.kind !== k.VariableStatement) return [];
  const out: string[] = [];
  const bind = (name: Ast.Node | undefined): void => {
    if (!name) return; // an item its pattern skips: `const [, minor] = ...`
    if (name.kind === k.Identifier) out.push((name as Ast.Identifier).text);
    else name.forEachChild((element) => { if (element.kind === k.BindingElement) bind((element as Ast.BindingElement).name); });
  };
  for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) bind(declaration.name);
  return out;
}

/** The names statements of a module declare, with the module's other names for them (`const Alias = Inner`). */
export function ownNames(compiler: Compiler, own: readonly Ast.Node[]): string[] {
  const k = compiler.backend.ast.SyntaxKind;
  const names = new Set(own.flatMap((statement) => declaredNames(compiler, statement)));
  const again = own.flatMap((statement) => [...statement.getSourceFile().statements]).flatMap((statement) =>
    statement.kind === k.VariableStatement ? [...(statement as Ast.VariableStatement).declarationList.declarations] : []);
  for (let size = -1; size !== names.size;) {
    size = names.size;
    for (const { name, initializer } of again) {
      if (name.kind === k.Identifier && initializer?.kind === k.Identifier && names.has((initializer as Ast.Identifier).text)) names.add((name as Ast.Identifier).text);
    }
  }
  return [...names];
}

/** The name a function is declared or held under (`function f`, `const f = () => ...`). */
export function declaredName(compiler: Compiler, fn: Ast.Node): Ast.Identifier | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  const name = fn.kind === k.FunctionDeclaration ? (fn as Ast.FunctionDeclaration).name
    : fn.parent?.kind === k.VariableDeclaration && (fn.parent as Ast.VariableDeclaration).initializer === fn ? (fn.parent as Ast.VariableDeclaration).name : undefined;
  return name?.kind === k.Identifier ? name as Ast.Identifier : undefined;
}

/** Whether a module imports a name from outside the project (`import * as R from 'ramda'`). */
export function importedFromPackage(compiler: Compiler, sourceFile: Ast.SourceFile, name: string): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  for (const id of identifiersNamed(compiler, sourceFile, name)) {
    const { parent } = id;
    if (parent?.kind !== k.NamespaceImport && parent?.kind !== k.ImportClause && parent?.kind !== k.ImportSpecifier) continue;
    let declaration: Ast.Node | undefined = parent;
    while (declaration && declaration.kind !== k.ImportDeclaration) declaration = declaration.parent;
    const specifier = (declaration as Ast.ImportDeclaration | undefined)?.moduleSpecifier.getText(sourceFile).slice(1, -1);
    const target = compiler.callerIndexOfProgram().resolvedImportsOf(sourceFile.fileName).find((each) => each.specifier === specifier)?.target;
    return !target || !compiler.sourceFiles().includes(target);
  }
  return false;
}

/** The name of a member of an object literal; null when it is computed. */
export function propertyName(compiler: Compiler, member: Ast.Node, sourceFile: Ast.SourceFile): string | null {
  const k = compiler.backend.ast.SyntaxKind;
  const name = (member as Ast.PropertyAssignment).name as Ast.Node | undefined;
  if (!name) return null;
  if (name.kind === k.Identifier || name.kind === k.StringLiteral || name.kind === k.NumericLiteral) return (name as Ast.Identifier).text;
  void sourceFile;
  return null;
}
