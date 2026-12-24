/**
 * Whether two texts of a module hold the same code, for an edit of a component many modules use: what differs is
 * comments, white space, the text between a host element's tags (`<b>Name</b>`) or a string attribute of one that only
 * the page shows (`className="label"`). No other module reads any of it, so none compiles to something else, but for the
 * lines a diagnostic names (`Compiler.changedNoCode`).
 *
 * Told from the two trees, not from the texts: the same nodes in the same order, with the same tokens. Whatever this does
 * not know is another code.
 */
import type { Ast, Backend } from '../checker/backend.ts';

/** String attributes of a host element that no code reads as anything but text: never `name`, `value`, `type` or `key`. */
const SHOWN = /^(?:class|className|id|title|role|alt|placeholder|(?:data|aria)-[\w-]+)$/;

/** The tokens of a text that holds no string: white space and comments are left out. */
const tokens = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n\r\u2028\u2029]*|\s+/g, '');

export function sameCode(before: Ast.SourceFile, after: Ast.SourceFile, kind: Backend['ast']['SyntaxKind']): boolean {
  // The checker reads types in the comments of a JavaScript file.
  if (!/\.[cm]?tsx?$/.test(after.fileName) || /\.d\.[cm]?ts$/.test(after.fileName)) return false;
  // A directive for the checker in the comments a file starts with: `/** @jsxImportSource preact */`, `/// <reference>`.
  const first = (file: Ast.SourceFile) => file.text.slice(0, file.statements[0]?.getStart(file) ?? file.text.length);
  if (first(before) !== first(after) && /@|\/\/\//.test(first(before) + first(after))) return false;
  // A comment for the compiler: `// tactiql-ignore TACTIQL1372`.
  const ignores = (file: Ast.SourceFile) => file.text.match(/tactiql-ignore[^\n\r]*/g)?.join('\n');
  if (ignores(before) !== ignores(after)) return false;

  /** Nodes whose own layout says nothing: statements, functions, and what JSX is written in. Of any other the text is one. */
  const open = new Set<Ast.SyntaxKind>([
    kind.SourceFile, kind.FunctionDeclaration, kind.VariableStatement, kind.VariableDeclarationList, kind.VariableDeclaration, kind.Block,
    kind.ReturnStatement, kind.IfStatement, kind.ExpressionStatement, kind.ExportAssignment, kind.ArrowFunction, kind.FunctionExpression,
    kind.ParenthesizedExpression, kind.ConditionalExpression, kind.BinaryExpression, kind.CallExpression,
    kind.JsxElement, kind.JsxSelfClosingElement, kind.JsxOpeningElement, kind.JsxFragment, kind.JsxAttributes, kind.JsxAttribute, kind.JsxExpression,
  ]);
  const childrenOf = (node: Ast.Node): Ast.Node[] => {
    const out: Ast.Node[] = [];
    node.forEachChild((child) => void out.push(child));
    return out;
  };
  const isHost = (tag: Ast.Node, file: Ast.SourceFile) => tag.kind === kind.Identifier && /^[a-z]/.test(tag.getText(file));
  /** An attribute the page alone shows, a string written out. */
  const isShown = (node: Ast.Node, file: Ast.SourceFile) => {
    if (node.kind !== kind.JsxAttribute) return false;
    const { name, initializer } = node as Ast.JsxAttribute;
    return initializer?.kind === kind.StringLiteral && SHOWN.test(name.getText(file));
  };

  const list = (as: readonly Ast.Node[], bs: readonly Ast.Node[]) => as.length === bs.length && as.every((a, index) => same(a, bs[index]!));

  /** What an element holds: of a host element without its text, of any without the white space and comments JSX leaves out. */
  const held = (children: readonly Ast.Node[], host: boolean, file: Ast.SourceFile) => children.filter((child) => {
    if (child.kind === kind.JsxExpression) return !!(child as Ast.JsxExpression).expression;
    if (child.kind !== kind.JsxText) return true;
    const text = file.text.slice(child.pos, child.end);
    return !host && !(/[\n\r]/.test(text) && !text.trim());
  });

  /** The attributes of an element; of a host element without those only the page shows, where no spread is among them. */
  const attributes = (a: Ast.JsxOpeningLikeElement, b: Ast.JsxOpeningLikeElement) => {
    const [as, bs] = [childrenOf(a.attributes), childrenOf(b.attributes)];
    if (!isHost(a.tagName, before)) return list(as, bs);
    if ([...as, ...bs].some((each) => each.kind === kind.JsxSpreadAttribute)) {
      return as.length === bs.length && as.every((each, index) => {
        const other = bs[index]!;
        return same(each, other) || isShown(each, before) && isShown(other, after) &&
          (each as Ast.JsxAttribute).name.getText(before) === (other as Ast.JsxAttribute).name.getText(after);
      });
    }
    return list(as.filter((each) => !isShown(each, before)), bs.filter((each) => !isShown(each, after)));
  };

  const same = (a: Ast.Node, b: Ast.Node): boolean => {
    if (a.kind !== b.kind) return false;
    if (a.kind !== kind.SourceFile && a.getText(before) === b.getText(after)) return true;
    if (!open.has(a.kind)) return false;
    if (a.kind === kind.JsxElement) {
      const [from, to] = [a as Ast.JsxElement, b as Ast.JsxElement];
      const host = isHost(from.openingElement.tagName, before);
      return same(from.openingElement, to.openingElement) && list(held(from.children, host, before), held(to.children, host, after));
    }
    if (a.kind === kind.JsxFragment) return list(held((a as Ast.JsxFragment).children, false, before), held((b as Ast.JsxFragment).children, false, after));
    if (a.kind === kind.JsxOpeningElement || a.kind === kind.JsxSelfClosingElement) {
      const [from, to] = [a as Ast.JsxOpeningLikeElement, b as Ast.JsxOpeningLikeElement];
      return same(from.tagName, to.tagName) && list(from.typeArguments ?? [], to.typeArguments ?? []) && attributes(from, to);
    }
    const [as, bs] = [childrenOf(a), childrenOf(b)];
    if (!list(as, bs)) return false;
    // The tokens between the nodes: `const` or `let`, `async`, a mark no node holds.
    const between = (node: Ast.Node, children: readonly Ast.Node[], file: Ast.SourceFile) => {
      let at = node.kind === kind.SourceFile ? 0 : node.getStart(file);
      const out: string[] = [];
      for (const child of children) {
        out.push(tokens(file.text.slice(at, Math.max(at, child.getStart(file)))));
        at = child.end;
      }
      return [...out, tokens(file.text.slice(at, node.end))].join('\0');
    };
    return between(a, as, before) === between(b, bs, after);
  };
  return same(before, after);
}
