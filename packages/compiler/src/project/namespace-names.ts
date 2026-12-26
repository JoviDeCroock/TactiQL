/**
 * The names a module of the project is known under as a whole: `export * as cells from './cells'` of a barrel, and what
 * that is exported as further on. Told from import and export statements alone, as `mayImport`.
 */
import type { Ast } from '../checker/backend.ts';

export interface NamespaceUses {
  /** Each name some module exports a namespace under that may have the first module's exports. */
  readonly names: ReadonlySet<string>;
  /** The modules that hand such a namespace on whole (`fill(cells)`, `{ ...cells }`): what they do with an export need not spell its name. */
  readonly whole: readonly string[];
}

/** For the exports of `home`: `importersOf` gives the modules that import or re-export one, `sourceOf` a module's syntax. */
export function namespaceUses(k: typeof Ast.SyntaxKind, home: string, importersOf: (file: string) => Iterable<string>, sourceOf: (file: string) => Ast.SourceFile | undefined): NamespaceUses {
  const names = new Set<string>();
  const whole = new Set<string>();
  const seen = new Set([home]);
  const queue = [home];
  while (queue.length) {
    for (const file of importersOf(queue.shift()!)) {
      const source = sourceOf(file);
      if (!source) continue;
      const found = namespacesIn(k, source, names);
      for (const name of found.exported) names.add(name);
      if (found.whole) whole.add(file);
      if (!found.carries || seen.has(file)) continue;
      seen.add(file);
      queue.push(file);
    }
  }
  return { names, whole: [...whole] };
}

/** The namespaces a module exports, by name; whether it exports anything of another module; whether it hands a namespace on. */
function namespacesIn(k: typeof Ast.SyntaxKind, source: Ast.SourceFile, names: ReadonlySet<string>): { exported: string[]; carries: boolean; whole: boolean } {
  const imported = new Set<string>();
  const namespaces = new Set<string>();
  const exported: string[] = [];
  let carries = false;
  const bind = (local: string, from: string) => {
    imported.add(local);
    if (names.has(from)) namespaces.add(local);
  };
  for (const statement of source.statements) {
    if (statement.kind !== k.ImportDeclaration) continue;
    const clause = (statement as Ast.ImportDeclaration).importClause;
    const bindings = clause?.namedBindings;
    if (clause?.name) bind(clause.name.text, 'default');
    if (bindings?.kind === k.NamespaceImport) {
      imported.add((bindings as Ast.NamespaceImport).name.text);
      namespaces.add((bindings as Ast.NamespaceImport).name.text);
    } else if (bindings) for (const element of (bindings as Ast.NamedImports).elements) bind(element.name.text, (element.propertyName ?? element.name).text);
  }
  for (const statement of source.statements) {
    if (statement.kind === k.ExportAssignment) {
      const { expression } = statement as Ast.ExportAssignment;
      if (expression.kind !== k.Identifier || !imported.has((expression as Ast.Identifier).text)) continue;
      carries = true;
      if (namespaces.has((expression as Ast.Identifier).text)) exported.push('default');
    }
    if (statement.kind !== k.ExportDeclaration) continue;
    const { exportClause: clause, moduleSpecifier } = statement as Ast.ExportDeclaration;
    carries ||= !!moduleSpecifier;
    if (clause?.kind === k.NamespaceExport) exported.push((clause as Ast.NamespaceExport).name.text);
    if (clause?.kind !== k.NamedExports) continue;
    for (const element of (clause as Ast.NamedExports).elements) {
      const from = (element.propertyName ?? element.name).text;
      if (!moduleSpecifier && imported.has(from)) carries = true;
      if (moduleSpecifier ? names.has(from) : namespaces.has(from)) exported.push(element.name.text);
    }
  }
  return { exported, carries, whole: namespaces.size > 0 && [...usedWhole(k, source)].some((name) => namespaces.has(name)) };
}

/** By module: the names used as values other than for one member (`cells.text`). Kept while the module has the same text. */
const wholeNames = new WeakMap<Ast.SourceFile, ReadonlySet<string>>();

function usedWhole(k: typeof Ast.SyntaxKind, source: Ast.SourceFile): ReadonlySet<string> {
  const known = wholeNames.get(source);
  if (known) return known;
  const names = new Set<string>();
  const visit = (node: Ast.Node, parent: Ast.Node): void => {
    if (node.kind === k.ImportDeclaration || node.kind === k.ExportDeclaration || node.kind === k.TypeReference || node.kind === k.TypeQuery) return;
    // (`cells.text`: neither the object nor the member's name is handed on.)
    if (node.kind === k.Identifier && parent.kind !== k.PropertyAccessExpression) names.add((node as Ast.Identifier).text);
    node.forEachChild((child) => visit(child, node));
  };
  source.forEachChild((child) => visit(child, source));
  wholeNames.set(source, names);
  return names;
}
