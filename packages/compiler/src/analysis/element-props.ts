/**
 * Reads through the props of a JSX element (`tabs.map((tab) => tab.props.todo.text)`). React and Preact type them `any`,
 * so the checker does not say what is read, and nothing else would: the data is what some `<Tab todo={todo} />` was given.
 * Found by the syntax: what is read by the name of a prop that some element of the project is given schema data as.
 */
import type { Ast } from '../checker/backend.ts';

type Kinds = typeof Ast.SyntaxKind;

/** A read of an element's props: the prop's name, undefined where the props are used whole (`show(tab.props)`). */
export interface ElementPropRead {
  readonly node: Ast.Node;
  readonly name: string | undefined;
  /** The element, or the pattern that takes it apart. */
  readonly of: Ast.Node;
  /** Whether its props have a type, not `any`. */
  readonly typed?: true | undefined;
}

/** Whether a module's text may read an element's props at all: by a dot, a key in brackets, or a name in a pattern. */
const READS_PROPS = /\.\s*props\b|\[\s*['"`]props['"`]\s*\]|[{,]\s*['"]?props['"]?\s*[,:=}]/;

const EQUALITY = ['EqualsEqualsToken', 'EqualsEqualsEqualsToken', 'ExclamationEqualsToken', 'ExclamationEqualsEqualsToken'] as const;

/** Every read of the props of what `isElement` says is an element. */
export function elementPropReads(sourceFile: Ast.SourceFile, k: Kinds, isElement: (node: Ast.Node) => boolean): ElementPropRead[] {
  if (!READS_PROPS.test(sourceFile.text)) return [];
  const out: ElementPropRead[] = [];
  const outer = (node: Ast.Node): Ast.Node => {
    let at = node;
    while (at.parent && (at.parent.kind === k.ParenthesizedExpression || at.parent.kind === k.NonNullExpression || at.parent.kind === k.AsExpression)) at = at.parent;
    return at;
  };
  /** What a test of the props asks of them: a name (`'onClick' in child.props`), nothing (`typeof child.props`, `child.props !== null`), or false for any other use. */
  const asked = (at: Ast.Node, up: Ast.Node | undefined): string | undefined | false => {
    if (up?.kind === k.TypeOfExpression) return undefined;
    if (up?.kind === k.PrefixUnaryExpression) return (up as Ast.PrefixUnaryExpression).operator === k.ExclamationToken ? undefined : false;
    if (up?.kind !== k.BinaryExpression) return false;
    const { left, right, operatorToken } = up as Ast.BinaryExpression;
    if (operatorToken.kind === k.InKeyword) return right === at && left.kind === k.StringLiteral ? (left as Ast.StringLiteral).text : false;
    if (operatorToken.kind === k.AmpersandAmpersandToken) return left === at ? undefined : false;
    return EQUALITY.some((name) => operatorToken.kind === k[name]) ? undefined : false;
  };
  const taken = (pattern: Ast.Node, whole: Ast.Node, of: Ast.Node): void => {
    if (pattern.kind !== k.ObjectBindingPattern) return void out.push({ node: whole, name: undefined, of });
    for (const element of (pattern as Ast.ObjectBindingPattern).elements) {
      const key = element.propertyName ?? element.name;
      out.push({ node: element, name: !element.dotDotDotToken && key && (key.kind === k.Identifier || key.kind === k.StringLiteral) ? (key as Ast.Identifier).text : undefined, of });
    }
  };
  const named = (key: Ast.Node | undefined): boolean =>
    !!key && (key.kind === k.Identifier || key.kind === k.StringLiteral || key.kind === k.NoSubstitutionTemplateLiteral) && (key as Ast.Identifier).text === 'props';
  /** The element `props` is read off (`tab.props`, `tab['props']`). */
  const readOff = (node: Ast.Node): Ast.Node | undefined => {
    const of = node.kind === k.PropertyAccessExpression && named((node as Ast.PropertyAccessExpression).name) ? (node as Ast.PropertyAccessExpression).expression
      : node.kind === k.ElementAccessExpression && (node as Ast.ElementAccessExpression).argumentExpression.kind !== k.Identifier &&
        named((node as Ast.ElementAccessExpression).argumentExpression) ? (node as Ast.ElementAccessExpression).expression : undefined;
    return of && of.kind !== k.ThisKeyword && isElement(of) ? of : undefined;
  };
  const visit = (node: Ast.Node): void => {
    const of = readOff(node);
    if (of) {
      const at = outer(node);
      const up = at.parent;
      const name = asked(at, up);
      if (name !== false) {
        if (name !== undefined) out.push({ node: up!, name, of });
      } else if (up?.kind === k.PropertyAccessExpression && (up as Ast.PropertyAccessExpression).expression === at) out.push({ node: up, name: (up as Ast.PropertyAccessExpression).name.text, of });
      else if (up?.kind === k.ElementAccessExpression && (up as Ast.ElementAccessExpression).expression === at) {
        const key = (up as Ast.ElementAccessExpression).argumentExpression;
        out.push({ node: up, name: key?.kind === k.StringLiteral ? (key as Ast.StringLiteral).text : undefined, of });
      } else if (up?.kind === k.VariableDeclaration && (up as Ast.VariableDeclaration).initializer === at) taken((up as Ast.VariableDeclaration).name, node, of);
      else out.push({ node, name: undefined, of });
    } else if (node.kind === k.ObjectBindingPattern) {
      // `const { props } = tab`, `const { props: { todo } } = tab`, `tabs.map(({ props }) => ...)`, `for (const { props } of tabs)`,
      // `const [{ props }] = tabs`: the type of what the pattern takes apart.
      for (const element of (node as Ast.ObjectBindingPattern).elements) {
        if (!element.dotDotDotToken && named(element.propertyName ?? element.name) && isElement(node)) taken(element.name!, element, node);
      }
    } else if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken &&
      (node as Ast.BinaryExpression).left.kind === k.ObjectLiteralExpression) {
      // `({ props } = tab)`
      for (const property of ((node as Ast.BinaryExpression).left as Ast.ObjectLiteralExpression).properties) {
        if (named((property as Ast.PropertyAssignment).name) && isElement((node as Ast.BinaryExpression).right)) out.push({ node: property, name: undefined, of: (node as Ast.BinaryExpression).right });
      }
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return out;
}

/** The names of the props some element of a module is given data as (`todo` of `<Tab todo={todo} />`). */
export function dataProps(sourceFile: Ast.SourceFile, k: Kinds, isData: (value: Ast.Node) => boolean): Set<string> {
  const out = new Set<string>();
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.JsxAttribute) {
      const { name, initializer } = node as Ast.JsxAttribute;
      const value = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
      if (name.kind === k.Identifier && value && !out.has((name as Ast.Identifier).text) && isData(value)) out.add((name as Ast.Identifier).text);
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return out;
}
