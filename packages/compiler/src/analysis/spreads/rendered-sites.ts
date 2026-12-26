/**
 * Whether a component is certain to render once its parent has its data: what the code of a component made with
 * `lazy()` or `dynamic()` may be loaded for before it does (see `lazyLoads` in link/lazy-code.ts).
 */
import { dirname } from 'node:path';
import type { Ast } from '../../checker/backend.ts';
import type { RootIR } from '../../ir.ts';
import { LATER } from '../../schema/codegen.ts';
import { same } from '../../shared/node-keys.ts';
import { MANIFESTS } from '../../shared/own-packages.ts';
import { RENDER_HOOK_PACKAGES } from '../analyze-tables.ts';
import { isExternalPath } from '../builtins.ts';
import { LaterParts } from './later-parts.ts';

/** Components of React and Preact that render their children, whatever their props. */
const RENDER_CHILDREN = new Set(['Fragment', 'Profiler', 'StrictMode', 'Suspense']);
/** Those of the generated module. */
const OWN_RENDER_CHILDREN = new Set([LATER, 'QueryBoundary']);
/** The methods that make a class component an error boundary: it renders its children until one of them throws. */
const BOUNDARY_METHODS = new Set(['componentDidCatch', 'getDerivedStateFromError']);

export abstract class RenderedSites extends LaterParts {
  /**
   * Whether what the data at a range of `root`'s function is handed to (`<Details todo={todo} />`) renders whenever that function returns: `always`; `guarded`,
   * under conditions the query can compute (its `@include` says whether); undefined when it may not, or nothing here
   * says that it does. Not said to render: an element inside a component that may leave its children out (`<Dialog>`), one held
   * in a variable or handed over as a prop, one in a callback, one behind a condition on data or state. An exit for data that is not
   * there (`if (!todo) return <NotFound />`) is no condition: it is what happens when the page has nothing to show.
   */
  rendersAt(root: RootIR, start: number, end: number): 'always' | 'guarded' | undefined {
    const k = this.kind;
    const data = this.nodeAt(start, end);
    const site = data && this.receiverOf(data);
    const meta = root.kind === 'operation' ? this.operationMeta.get(root) : undefined;
    // What a call reads of a definition's data, or a hook's: the function that calls renders it.
    const reader = root.kind === 'fragment' ? this.readerStarts.get(root) : undefined;
    const fn = root.kind === 'operation' ? meta?.boundary : reader && !reader.context ? this.functionAround(reader.node) : this.fragmentFns.get(root);
    const started = meta?.callStart ?? reader?.node.getStart(this.sourceFile);
    if (!site || !fn) return undefined;
    const tests: { test: Ast.Node; positive: boolean }[] = [];
    let child: Ast.Node = site;
    for (let node = site.parent; node; child = node, node = node.parent) {
      if (same(node, fn)) break;
      switch (node.kind) {
        case k.ParenthesizedExpression: case k.AsExpression: case k.SatisfiesExpression: case k.NonNullExpression:
        case k.JsxFragment: case k.ReturnStatement:
          continue;
        case k.JsxExpression:
          if (node.parent?.kind === k.JsxAttribute) return undefined;
          continue;
        case k.JsxElement:
          // (The element itself, of which the walk starts at the opening tag.)
          if (!same((node as Ast.JsxElement).openingElement, child) && !this.rendersChildren((node as Ast.JsxElement).openingElement)) return undefined;
          continue;
        case k.ConditionalExpression: {
          const { condition, whenTrue } = node as Ast.ConditionalExpression;
          if (same(child, condition)) return undefined;
          tests.push({ test: condition, positive: same(child, whenTrue) });
          continue;
        }
        case k.BinaryExpression: {
          const { left, operatorToken: { kind: operator } } = node as Ast.BinaryExpression;
          if (same(child, left) || (operator !== k.AmpersandAmpersandToken && operator !== k.BarBarToken)) return undefined;
          tests.push({ test: left, positive: operator === k.AmpersandAmpersandToken });
          continue;
        }
        case k.IfStatement: {
          const { expression, thenStatement } = node as Ast.IfStatement;
          tests.push({ test: expression, positive: same(child, thenStatement) });
          continue;
        }
        case k.Block:
          for (const statement of (node as Ast.Block).statements) {
            if (same(statement, child)) break;
            // One that left before the query started: the query started, so it did not.
            if (started !== undefined && statement.end <= started) continue;
            const exit = statement as Ast.IfStatement;
            if (statement.kind === k.IfStatement && !exit.elseStatement && this.exits(exit.thenStatement)) {
              if (!this.missingData(exit.expression)) tests.push({ test: exit.expression, positive: false });
            } else if (this.mayLeave(statement)) return undefined;
          }
          continue;
        default:
          return undefined;
      }
    }
    if (!tests.length) return 'always';
    return this.selectedUnder(root, tests) ? 'guarded' : undefined;
  }

  private functionAround(node: Ast.Node): Ast.Node | undefined {
    let around: Ast.Node | undefined = node.parent;
    while (around && !this.isFunctionBoundary(around)) around = around.parent;
    return around;
  }

  /** The JSX tag a value is a prop of, or the call it is an argument of: what renders with it. The tag itself, given one. */
  private receiverOf(data: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let node = data;
    const through = new Set<Ast.SyntaxKind>([k.JsxAttribute, k.JsxSpreadAttribute, k.JsxAttributes, k.JsxExpression, k.ParenthesizedExpression, k.NonNullExpression, k.AsExpression]);
    while (node.kind !== k.JsxOpeningElement && node.kind !== k.JsxSelfClosingElement && (through.has(node.kind) || (node.parent && through.has(node.parent.kind)))) node = node.parent;
    if (node.kind === k.JsxOpeningElement || node.kind === k.JsxSelfClosingElement) return node;
    const call = node.parent;
    return call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments.some((argument) => same(argument, node)) ? call : undefined;
  }

  /** `if (!todo)`, `if (!viewer || !viewer.team)`: tests alone that an object of the data is there. */
  private missingData(test: Ast.Node): boolean {
    return this.partsOf(test, false).every((part) => {
      const inner = this.skipOuter(part);
      return inner.kind === this.kind.PrefixUnaryExpression && (inner as Ast.PrefixUnaryExpression).operator === this.kind.ExclamationToken &&
        this.existenceTest(inner) && !!this.queryDataIn((inner as Ast.PrefixUnaryExpression).operand);
    });
  }

  /**
   * Whether the `@include` of what is read under these conditions is all of them: an operation's holds every one that can be
   * computed where the query starts (`conditionOf`), a fragment's one alone, a prop (`fragmentCondition`).
   */
  private selectedUnder(root: RootIR, tests: readonly { test: Ast.Node; positive: boolean }[]): boolean {
    const parts = tests.flatMap(({ test, positive }) => {
      let inner = this.skipOuter(test);
      while (inner.kind === this.kind.PrefixUnaryExpression && (inner as Ast.PrefixUnaryExpression).operator === this.kind.ExclamationToken) {
        positive = !positive;
        inner = this.skipOuter((inner as Ast.PrefixUnaryExpression).operand);
      }
      return this.partsOf(inner, positive);
    });
    if (root.kind === 'operation') return parts.every((part) => this.canHoist(this.skipOuter(part), root, 'guard') && this.totalText(part) !== undefined);
    const fn = this.fragmentFns.get(root);
    return parts.length === 1 && !!fn && !!this.slotOf(this.skipOuter(parts[0]!), fn);
  }

  /** Whether an element renders its children: a host element, a context's provider, an error boundary, `<Suspense>`, `<Later>`. */
  private rendersChildren(element: Ast.JsxOpeningElement): boolean {
    const k = this.kind;
    if (element.tagName.kind === k.Identifier && /^[a-z]/.test((element.tagName as Ast.Identifier).text)) return true;
    if (this.providedBy(element)) return true;
    const name = this.nameNodeOf(element.tagName);
    let symbol = name && this.symbolAt(name);
    if (!symbol) return false;
    if (symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.facts.aliased(symbol);
    const { name: known, declarations } = symbol;
    if (declarations.some((declaration) => declaration.path === this.host.generatedPath)) return OWN_RENDER_CHILDREN.has(known);
    if (RENDER_CHILDREN.has(known) && declarations.some((declaration) => isExternalPath(declaration.path) && RENDER_HOOK_PACKAGES.has(MANIFESTS.nearest(dirname(declaration.path))?.name ?? ''))) return true;
    return declarations.some((declaration) => {
      const node = declaration.resolve();
      return node?.kind === k.ClassDeclaration && (node as Ast.ClassDeclaration).members.some((member) => {
        const { name } = member as Ast.MethodDeclaration;
        return name?.kind === k.Identifier && BOUNDARY_METHODS.has((name as Ast.Identifier).text);
      });
    });
  }
}
