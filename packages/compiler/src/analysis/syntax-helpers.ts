/**
 * What the analysis asks of the syntax of the module alone (wrappers, calls, function nodes,
 * literal keys, names), and how it reports a diagnostic.
 */
import type { Ast } from '../checker/backend.ts';
import { enrich, type Code, type Diagnostic, type ExtraArgs, type Severity } from '../diagnostics/diagnostics.ts';
import type { FnNode } from './analysis-types.ts';
import { graphqlName, moduleNameOf } from '../project/module-names.ts';
import { same } from '../shared/node-keys.ts';
import type { ModuleAnalysis } from './module/module-analysis.ts';

/** Parentheses, `!`, `as`, `satisfies` and `<T>`: nothing at runtime but the expression inside (see `skipOuter`). */
export function isWrapper(mod: ModuleAnalysis, node: Ast.Node): boolean {
  return isWrapperOf(mod.kind, node);
}

/** The same, by the syntax kinds alone. */
export function isWrapperOf(k: ModuleAnalysis['kind'], node: Ast.Node): boolean {
  return node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression || node.kind === k.AsExpression ||
    node.kind === k.SatisfiesExpression || node.kind === k.TypeAssertionExpression;
}

export function skipOuter(mod: ModuleAnalysis, node: Ast.Node): Ast.Node {
  while (isWrapper(mod, node)) node = (node as Ast.ParenthesizedExpression).expression;
  return node;
}

/** `a.b.c` as its root `a` and the names read from it; an element access ends the walk. */
export function propertyPath(mod: ModuleAnalysis, expression: Ast.Node): { root: Ast.Node; names: string[] } {
  const names: string[] = [];
  let root = skipOuter(mod, expression);
  while (root.kind === mod.kind.PropertyAccessExpression) {
    names.unshift((root as Ast.PropertyAccessExpression).name.text);
    root = skipOuter(mod, (root as Ast.PropertyAccessExpression).expression);
  }
  return { root, names };
}

export function isFunctionLiteral(mod: ModuleAnalysis, node: Ast.Node): node is Ast.ArrowFunction | Ast.FunctionExpression {
  return node.kind === mod.kind.ArrowFunction || node.kind === mod.kind.FunctionExpression;
}

export function isFnNode(mod: ModuleAnalysis, node: Ast.Node): node is FnNode {
  const k = mod.kind;
  return (
    node.kind === k.FunctionDeclaration ||
    node.kind === k.FunctionExpression ||
    node.kind === k.ArrowFunction ||
    node.kind === k.MethodDeclaration
  );
}

export function isFunctionBoundary(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  return (
    isFnNode(mod, node) ||
    node.kind === k.Constructor ||
    node.kind === k.GetAccessor ||
    node.kind === k.SetAccessor
  );
}

/** Whether a node is a call that makes an element (`createElement(Row, { todo })`): what follows the component is its props. */
export function makesElement(k: typeof Ast.SyntaxKind, node: Ast.Node): boolean {
  if (node.kind !== k.CallExpression) return false;
  const { expression } = node as Ast.CallExpression;
  const name = expression.kind === k.PropertyAccessExpression ? (expression as Ast.PropertyAccessExpression).name : expression;
  return name.kind === k.Identifier && (name as Ast.Identifier).text === 'createElement';
}

export function isCallLike(mod: ModuleAnalysis, node: Ast.Node): node is Ast.CallExpression | Ast.NewExpression {
  return node.kind === mod.kind.CallExpression || node.kind === mod.kind.NewExpression;
}

export function textOf(mod: ModuleAnalysis, node: Ast.Node): string {
  return mod.sourceFile.text.slice(node.getStart(mod.sourceFile), node.end);
}

/** The call a member access is the callee of, e.g. `x.todos` in `x.todos({ ... })`. */
export function callOf(mod: ModuleAnalysis, access: Ast.Node): Ast.CallExpression | undefined {
  let node = access;
  let parent = node.parent;
  while (parent && isWrapper(mod, parent)) {
    node = parent;
    parent = node.parent;
  }
  if (parent && parent.kind === mod.kind.CallExpression && same((parent as Ast.CallExpression).expression, node)) {
    return parent as Ast.CallExpression;
  }
  return undefined;
}

/**
 * A member access as a callee or receiver is classified: `o.f`, `o?.f` and `o['f']`
 * (a literal key) are the same member `f` of `o`. A computed key has no name.
 */
export function calleeMember(mod: ModuleAnalysis, node: Ast.Node): { receiver: Ast.Node; name: string | undefined; nameNode: Ast.Node } | undefined {
  const k = mod.kind;
  const member = skipOuter(mod, node);
  if (member.kind === k.PropertyAccessExpression) {
    const access = member as Ast.PropertyAccessExpression;
    return { receiver: skipOuter(mod, access.expression), name: access.name.text, nameNode: access.name };
  }
  if (member.kind !== k.ElementAccessExpression) return undefined;
  const access = member as Ast.ElementAccessExpression;
  const key = skipOuter(mod, access.argumentExpression);
  return { receiver: skipOuter(mod, access.expression), name: literalKey(mod, key), nameNode: key };
}

/** A key written as a literal: `x["name"]`, `x[0]`. */
export function literalKey(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  node = skipOuter(mod, node);
  if (node.kind === k.StringLiteral || node.kind === k.NoSubstitutionTemplateLiteral || node.kind === k.NumericLiteral) {
    return (node as Ast.StringLiteral).text;
  }
  return undefined;
}

/** A class member's name that is no property name, for its fragment: `#title` as `title`, `[renderRow]` (a symbol) as `renderRow`. */
export function memberSpelling(mod: ModuleAnalysis, name: Ast.Node): string | undefined {
  const k = mod.kind;
  if (name.kind === k.PrivateIdentifier) return (name as Ast.PrivateIdentifier).text.slice(1);
  if (name.kind !== k.ComputedPropertyName) return undefined;
  const key = skipOuter(mod, (name as Ast.ComputedPropertyName).expression);
  return key.kind === k.Identifier || key.kind === k.PropertyAccessExpression ? textOf(mod, key).replace(/\W+/g, '_') : undefined;
}

/**
 * `${module}_${name}`, or the module's name for a function named as the module or as its file
 * (`Page` in `pages/Page.tsx`, named `pages_Page`): `pages_PageQuery`, as `PageQuery` was
 * before the module's name took a directory.
 */
export function qualifiedName(mod: ModuleAnalysis, name: string | undefined): string {
  const safe = name && graphqlName(name);
  return !safe || safe === mod.moduleName || safe === moduleNameOf(mod.file) ? mod.moduleName : `${mod.moduleName}_${safe}`;
}

/**
 * Builds a diagnostic for a range of this module's source. A code with several causes
 * names the recipe for this one (`extra.recipe`); an empty code is a position only.
 */
export function diagnosticAt<C extends Code | ''>(mod: ModuleAnalysis, severity: Severity, code: C, start: number, end: number, message: string, ...[extra]: ExtraArgs<C>): Diagnostic {
  const position = mod.sourceFile.getLineAndCharacterOfPosition(start);
  const diagnostic: Diagnostic = { severity, code, message, file: mod.file, start, end, line: position.line + 1, column: position.character + 1 };
  for (const [key, value] of Object.entries(extra ?? {})) if (value !== undefined) Object.assign(diagnostic, { [key]: value });
  return enrich(diagnostic);
}

export function reportAt<C extends Code>(mod: ModuleAnalysis, severity: Severity, code: C, node: Ast.Node, message: string, ...extra: ExtraArgs<C>): Diagnostic {
  const start = node.getStart(mod.sourceFile);
  const id = `${code}:${start}:${node.end}`;
  const previous = mod.reported.get(id);
  if (previous) return previous;
  const diagnostic = diagnosticAt(mod, severity, code, start, node.end, message, ...extra);
  mod.reported.set(id, diagnostic);
  mod.diagnostics.push(diagnostic);
  return diagnostic;
}

export function sourceText(mod: ModuleAnalysis): string {
  return mod.sourceFile.text;
}

/**
 * Where module-level declarations can be inserted without changing line numbers or
 * meaning: after the directive prologue ("use client"), and otherwise right before
 * the first statement, so a leading shebang or pragma comment such as
 * `@jsxImportSource` stays the first thing in the file.
 */
export function insertion(mod: ModuleAnalysis): { at: number; before: string; after: string } {
  const statements = mod.sourceFile.statements;
  let prologue: Ast.Node | undefined;
  for (const statement of statements) {
    const expression = (statement as Ast.ExpressionStatement).expression;
    if (statement.kind !== mod.kind.ExpressionStatement || expression.kind !== mod.kind.StringLiteral) break;
    prologue = statement;
  }
  if (prologue) {
    // A directive may rely on semicolon insertion; code on the same line needs a real one.
    const terminated = mod.sourceFile.text[prologue.end - 1] === ';';
    return { at: prologue.end, before: terminated ? ' ' : '; ', after: '' };
  }
  const first = statements[0];
  return { at: first ? first.getStart(mod.sourceFile) : mod.sourceFile.text.length, before: '', after: ' ' };
}

