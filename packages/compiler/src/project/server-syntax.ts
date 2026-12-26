/**
 * How the server's code reads, for the graph of server modules (`ServerGraph`) and what the server runs (`ServerRun`):
 * what a node is (a function, an export, a top-level declaration), its names, the module an `import()` loads, and the
 * calls and JSX renders in it.
 */
import type { Ast, Sync } from '../checker/backend.ts';
import { loadedBy } from './loader.ts';
import type { ServerHost, ServerOrigin } from './server.ts';

/**
 * How the server reaches a value: called or rendered (at `at`, by the call or JSX element
 * `site`, whose arguments the callee's parameters take), or exported by a root it runs.
 */
export interface Use {
  how: 'called' | 'rendered' | 'exported';
  file: string;
  at?: Ast.Node | undefined;
  /** For an export of a root: which. */
  origin?: ServerOrigin | undefined;
  /** The function whose code the call or render is in (none: a module's top-level code). */
  from?: Ast.Node | undefined;
  site?: Ast.Node | undefined;
  /** What the call returns is what is called or rendered (`const Boxed = boxed(Inner)`): follow the callee's returned values. */
  result?: boolean | undefined;
  /** The members taken of the value (`tabs.a`: `['a']`; `tabs[key]`: `['*']`, any of them). */
  path?: readonly string[] | undefined;
  /** For `a.b` whose `b` is a member of a type (a prop): `a`, to take `b` of. */
  object?: Ast.Node | undefined;
}

/** The text of a directive (`'use server'`), when the statement is one; it is one only before every other statement. */
export function directiveText(kind: typeof Ast.SyntaxKind, statement: Ast.Node): string | undefined {
  const expression = statement.kind === kind.ExpressionStatement ? (statement as Ast.ExpressionStatement).expression : undefined;
  return expression?.kind === kind.StringLiteral ? (expression as Ast.StringLiteral).text : undefined;
}

/** A top-level declaration: a function, a variable, a class, or `export default ...`. */
type Unit = Ast.Node;

export interface ModuleInfo {
  directive: 'use client' | 'use server' | undefined;
  /** Resolved project modules this one imports, with the specifier node. */
  imports: { file: string; node: Ast.Node }[];
  /** The modules it re-exports everything of (`export * from './handlers'`). */
  stars: string[];
}

export abstract class ServerSyntax {
  protected readonly host: ServerHost;
  /** The project module each `import('./x')` loads, by the key of its specifier (see `keyOf`). */
  protected abstract readonly loads: Map<string, string>;

  constructor(host: ServerHost) {
    this.host = host;
  }

  protected get kind() {
    return this.host.backend.ast.SyntaxKind;
  }

  /** The declaration a symbol stands for, as a node of its module. */
  protected declarationOf(symbol: Sync.Symbol): Ast.Node | undefined {
    return symbol.declarations?.[0]?.resolve();
  }

  /** What `use` reaches the server through, after the parentheses and assertions around it. */
  protected unwrap(node: Ast.Node): Ast.Node {
    const k = this.kind;
    let at = node;
    for (;;) {
      if (at.kind === k.ParenthesizedExpression || at.kind === k.AsExpression || at.kind === k.NonNullExpression ||
        at.kind === k.SatisfiesExpression || at.kind === k.TypeAssertionExpression || at.kind === k.AwaitExpression) {
        at = (at as Ast.ParenthesizedExpression).expression;
      } else {
        return at;
      }
    }
  }

  /** The values a function returns: its expression body, or what its `return` statements return (not those of functions in it). */
  protected returnsOf(fn: Ast.Node): Ast.Node[] {
    const k = this.kind;
    const body = (fn as { body?: Ast.Node }).body;
    if (!body) return [];
    if (body.kind !== k.Block) return [body];
    const out: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      if (this.isFunction(node)) return;
      if (node.kind === k.ReturnStatement) {
        const expression = (node as Ast.ReturnStatement).expression;
        if (expression) out.push(expression);
        return;
      }
      node.forEachChild(visit);
    };
    body.forEachChild(visit);
    return out;
  }

  /** The module an `import('./x')` call loads, if it is a project module. */
  protected loadOf(call: Ast.Node): string | undefined {
    if (call.kind !== this.kind.CallExpression || (call as Ast.CallExpression).expression.kind !== this.kind.ImportKeyword) return undefined;
    const [argument] = (call as Ast.CallExpression).arguments;
    return argument && this.loads.get(this.keyOf(argument));
  }

  /** A loader handed to `lazy()` or `dynamic()`: the project module and export it loads (see `loadedBy`). */
  protected loaderOf(argument: Ast.Node | undefined): { file: string; name: string } | undefined {
    const loaded = argument && loadedBy(this.kind, argument);
    const file = loaded && this.loads.get(this.keyOf(loaded.specifier));
    return loaded && file ? { file, name: loaded.name } : undefined;
  }

  /** `{ ssr: false }`, the option of `next/dynamic` that loads a component in the browser only. */
  protected isBrowserOnly(argument: Ast.Node): boolean {
    const k = this.kind;
    if (argument.kind !== k.ObjectLiteralExpression) return false;
    return (argument as Ast.ObjectLiteralExpression).properties.some((property) =>
      property.kind === k.PropertyAssignment && this.propertyName(property.name!) === 'ssr' &&
      (property as Ast.PropertyAssignment).initializer.kind === k.FalseKeyword);
  }

  /** The text of a property or binding name (`a`, `'a'`, `0`); none for a computed one. */
  protected propertyName(name: Ast.Node): string | undefined {
    const k = this.kind;
    if (name.kind === k.Identifier || name.kind === k.StringLiteral || name.kind === k.NumericLiteral || name.kind === k.PrivateIdentifier) return (name as Ast.Identifier).text;
    return undefined;
  }

  /** The name a callee goes by (`memo`, `React.memo`). */
  protected calleeName(callee: Ast.Node): string | undefined {
    const k = this.kind;
    if (callee.kind === k.Identifier) return (callee as Ast.Identifier).text;
    if (callee.kind === k.PropertyAccessExpression) return (callee as Ast.PropertyAccessExpression).name.text;
    return undefined;
  }

  /** Where a message points for a value: its name. */
  protected atOf(node: Ast.Node): Ast.Node {
    const at = this.unwrap(node);
    return at.kind === this.kind.PropertyAccessExpression ? (at as Ast.PropertyAccessExpression).name : at;
  }

  /** A JSX element's attributes. */
  protected attributesOf(element: Ast.Node): readonly Ast.Node[] {
    const k = this.kind;
    const opening = element.kind === k.JsxElement ? (element as Ast.JsxElement).openingElement : element;
    if (opening.kind !== k.JsxOpeningElement && opening.kind !== k.JsxSelfClosingElement) return [];
    return (opening as Ast.JsxOpeningElement).attributes.properties;
  }

  /** The calls and JSX renders in a node, as values the server calls or renders; inside functions too when `deep`. */
  protected collect(root: Ast.Node, file: string, value: (expression: Ast.Node, use: Use) => void, deep: boolean, from?: Ast.Node) {
    const k = this.kind;
    const visit = (node: Ast.Node) => {
      if (!deep && this.isFunction(node)) return;
      if (node.kind === k.CallExpression) {
        const callee = (node as Ast.CallExpression).expression;
        if (callee.kind !== k.ImportKeyword && callee.kind !== k.SuperKeyword) value(callee, { how: 'called', file, at: this.atOf(callee), site: node, from });
      } else if (node.kind === k.JsxOpeningElement || node.kind === k.JsxSelfClosingElement) {
        const tag = (node as Ast.JsxOpeningElement).tagName;
        // A lowercase tag is an element of the host (`<div>`), not a component.
        if (!(tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) && tag.kind !== k.ThisKeyword) {
          value(tag, { how: 'rendered', file, at: this.atOf(tag), site: node, from });
        }
      }
      node.forEachChild(visit);
    };
    if (deep && root.kind === k.VariableDeclaration) {
      const init = (root as Ast.VariableDeclaration).initializer;
      if (init) visit(init);
    } else if (deep && this.isFunction(root)) {
      root.forEachChild(visit);
    } else {
      visit(root);
    }
  }

  /** A unit's identity: nodes handed back for a declaration may be other objects than the module's own. */
  protected keyOf(unit: Unit): string {
    // `a.b` and `a.b().c` start at one position: the end tells them apart.
    return `${unit.getSourceFile().fileName}:${unit.pos}:${unit.end}:${unit.kind}`;
  }

  /** A function whose body starts with `'use server'`: an inline server action. */
  protected isServerFunction(node: Ast.Node): boolean {
    const body = (node as { body?: Ast.Node }).body;
    if (!body || body.kind !== this.kind.Block) return false;
    for (const statement of (body as Ast.Block).statements) {
      const expression = (statement as Ast.ExpressionStatement).expression;
      if (statement.kind !== this.kind.ExpressionStatement || expression.kind !== this.kind.StringLiteral) return false;
      if ((expression as Ast.StringLiteral).text === 'use server') return true;
    }
    return false;
  }

  /** What a function or declaration is called, for the messages. */
  protected unitName(unit: Ast.Node): string {
    const k = this.kind;
    const own = this.nameOf(unit);
    if (own) return own;
    if (unit.kind === k.ExportAssignment || this.isDefault(unit)) return 'the default export';
    const parent = unit.parent;
    if (parent?.kind === k.ExportAssignment) return 'the default export';
    // `const Ref = forwardRef((props, ref) => ...)`: the constant's name.
    const holder = parent?.kind === k.CallExpression ? parent.parent : parent;
    if (holder && (holder.kind === k.VariableDeclaration || holder.kind === k.PropertyAssignment || holder.kind === k.MethodDeclaration)) {
      const name = (holder as { name?: Ast.Node }).name;
      if (name && name.kind === k.Identifier) return (name as Ast.Identifier).text;
    }
    return 'a function';
  }

  /** The declarations of a top-level statement that the server can run. */
  protected unitsOf(statement: Ast.Node): Unit[] {
    const k = this.kind;
    if (statement.kind === k.FunctionDeclaration || statement.kind === k.ClassDeclaration || statement.kind === k.ExportAssignment) return [statement];
    if (statement.kind === k.VariableStatement) return [...(statement as Ast.VariableStatement).declarationList.declarations];
    return [];
  }

  protected nameOf(unit: Unit): string | undefined {
    const name = (unit as { name?: Ast.Node }).name;
    return name && name.kind === this.kind.Identifier ? (name as Ast.Identifier).text : undefined;
  }

  /** `export default function Page`, `export default memo(Page)`. */
  protected isDefault(statement: Ast.Node): boolean {
    return statement.kind === this.kind.ExportAssignment ||
      ((statement as { modifiers?: readonly Ast.Node[] }).modifiers ?? []).some((modifier) => modifier.kind === this.kind.DefaultKeyword);
  }

  protected isExported(statement: Ast.Node): boolean {
    return statement.kind === this.kind.ExportAssignment ||
      ((statement as { modifiers?: readonly Ast.Node[] }).modifiers ?? []).some((modifier) => modifier.kind === this.kind.ExportKeyword);
  }

  protected isFunction(node: Ast.Node): boolean {
    const k = this.kind;
    return node.kind === k.FunctionDeclaration || node.kind === k.FunctionExpression || node.kind === k.ArrowFunction ||
      node.kind === k.MethodDeclaration || node.kind === k.Constructor || node.kind === k.GetAccessor || node.kind === k.SetAccessor ||
      node.kind === k.ClassStaticBlockDeclaration;
  }
}
