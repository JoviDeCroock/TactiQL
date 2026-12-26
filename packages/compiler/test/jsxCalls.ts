/**
 * JSX as calls of `$h(type, props, ...children)`, for the soundness harness's `runProgram` (see `JSX_RUNTIME` there):
 * elements, fragments, attributes written out or `{expression}`, spread attributes, text and `{expression}` children.
 * `<Later>`'s children become a function, `children: () => [...]`: they render when their part of the response came.
 *
 * The TypeScript parser finds the JSX, so comments, strings, template literals and regular expressions are the parser's
 * business, not a hand-written scanner's (one that read `, <Later>` in a doc comment as a tag and hung, and took an
 * apostrophe in a comment for the start of a string, hiding the code after it). Everything that is not JSX is copied
 * as it is written. The walk follows the syntax tree: it ends.
 */
import { API } from 'typescript/sync';
import {
  SyntaxKind,
  type JsxElement,
  type JsxFragment,
  type JsxSelfClosingElement,
  type Node,
  type SourceFile,
} from 'typescript/ast';

type Jsx = JsxElement | JsxSelfClosingElement | JsxFragment;

let api: API | undefined;
let files = 0;

/** Stops the parser's process; the next call starts another. */
export const closeJsxParser = (): void => {
  api?.close();
  api = undefined;
};

/** Parses `source` as TSX and hands the tree to `use`. */
export const withTsx = <T>(source: string, use: (file: SourceFile) => T): T => {
  api ??= new API({ cwd: process.cwd() });
  const retained = api.createSourceFile(`/tactiql-jsx/${++files}.tsx`, source);
  try {
    return use(retained.sourceFile);
  } finally {
    retained.dispose();
  }
};

export const isJsx = (node: Node): node is Jsx =>
  node.kind === SyntaxKind.JsxElement ||
  node.kind === SyntaxKind.JsxSelfClosingElement ||
  node.kind === SyntaxKind.JsxFragment;

export const jsxToCalls = (source: string): string =>
  withTsx(source, (file) => {
    const start = (node: Node) => node.getStart(file);
    const text = (node: Node) => source.slice(start(node), node.end);
    /** The source of `node` (from `from`), each outermost JSX inside it as a call. */
    const code = (node: Node, from = start(node)): string => {
      if (isJsx(node)) return element(node);
      let out = '';
      let at = from;
      const visit = (child: Node): void => {
        if (isJsx(child)) {
          out += source.slice(at, start(child)) + element(child);
          at = child.end;
        } else child.forEachChild(visit);
      };
      node.forEachChild(visit);
      return out + source.slice(at, node.end);
    };
    const element = (node: Jsx): string => {
      const opening =
        node.kind === SyntaxKind.JsxElement
          ? node.openingElement
          : node.kind === SyntaxKind.JsxSelfClosingElement
            ? node
            : undefined;
      const name = opening ? text(opening.tagName) : '';
      const attributes: string[] = [];
      for (const attribute of opening?.attributes.properties ?? []) {
        if (attribute.kind === SyntaxKind.JsxSpreadAttribute) {
          attributes.push(`...(${code(attribute.expression)})`);
          continue;
        }
        const key = JSON.stringify(text(attribute.name));
        const value = attribute.initializer;
        if (!value) attributes.push(`${key}: true`);
        else if (value.kind === SyntaxKind.JsxExpression)
          attributes.push(`${key}: (${value.expression ? code(value.expression) : 'undefined'})`);
        else if (isJsx(value)) attributes.push(`${key}: ${element(value)}`);
        else attributes.push(`${key}: ${text(value)}`);
      }
      const children: string[] = [];
      for (const child of node.kind === SyntaxKind.JsxSelfClosingElement ? [] : node.children) {
        if (child.kind === SyntaxKind.JsxText) {
          const kept = source.slice(child.pos, child.end).replace(/\s+/g, ' ').trim();
          if (kept) children.push(JSON.stringify(kept));
        } else if (child.kind === SyntaxKind.JsxExpression) {
          // (`{/* a comment */}` holds no expression.)
          if (child.expression) children.push(`(${code(child.expression)})`);
        } else children.push(element(child as Jsx));
      }
      const type = !name ? '$Fragment' : /^[a-z]/.test(name) ? JSON.stringify(name) : name;
      // <Later>'s children render when their part of the response came: a function, see `JSX_RUNTIME`.
      if (name === 'Later')
        return `$h(Later, { ${[...attributes, `children: () => [${children.join(', ')}]`].join(', ')} })`;
      return `$h(${[type, `{ ${attributes.join(', ')} }`, ...children].join(', ')})`;
    };
    return code(file, 0);
  });
