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
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { nodeAt } from '../owners/owner-guards.ts';
import { exitsOf, mayLeave } from '../hoisting/pure-calls.ts';
import { isFunctionBoundary, skipOuter } from '../syntax-helpers.ts';
import { existenceTest, partsOf } from '../hoisting/quiet-code.ts';
import { queryDataIn } from '../bindings/assignments.ts';
import { canHoist } from '../hoisting/hoisted-arguments.ts';
import { totalText } from '../places/passed-arguments.ts';
import { slotOf } from '../fragment-arguments.ts';
import { providedBy } from '../argument-sites.ts';
import { nameNodeOf, symbolAt } from '../checker-access.ts';

/** Components of React and Preact that render their children, whatever their props. */
const RENDER_CHILDREN = new Set(['Fragment', 'Profiler', 'StrictMode', 'Suspense']);
/** Those of the generated module. */
const OWN_RENDER_CHILDREN = new Set([LATER, 'QueryBoundary']);
/** The methods that make a class component an error boundary: it renders its children until one of them throws. */
const BOUNDARY_METHODS = new Set(['componentDidCatch', 'getDerivedStateFromError']);

/**
 * Whether what the data at a range of `root`'s function is handed to (`<Details todo={todo} />`) renders whenever that function returns: `always`; `guarded`,
 * under conditions the query can compute (its `@include` says whether); undefined when it may not, or nothing here
 * says that it does. Not said to render: an element inside a component that may leave its children out (`<Dialog>`), one held
 * in a variable or handed over as a prop, one in a callback, one behind a condition on data or state. An exit for data that is not
 * there (`if (!todo) return <NotFound />`) is no condition: it is what happens when the page has nothing to show.
 */
export function rendersAt(mod: ModuleAnalysis, root: RootIR, start: number, end: number): 'always' | 'guarded' | undefined {
  const k = mod.kind;
  const data = nodeAt(mod, start, end);
  const site = data && receiverOf(mod, data);
  const meta = root.kind === 'operation' ? mod.operationMeta.get(root) : undefined;
  // What a call reads of a definition's data, or a hook's: the function that calls renders it.
  const reader = root.kind === 'fragment' ? mod.readerStarts.get(root) : undefined;
  const fn = root.kind === 'operation' ? meta?.boundary : reader && !reader.context ? functionAround(mod, reader.node) : mod.fragmentFns.get(root);
  const started = meta?.callStart ?? reader?.node.getStart(mod.sourceFile);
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
        if (!same((node as Ast.JsxElement).openingElement, child) && !rendersChildren(mod, (node as Ast.JsxElement).openingElement)) return undefined;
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
          if (statement.kind === k.IfStatement && !exit.elseStatement && exitsOf(mod, exit.thenStatement)) {
            if (!missingData(mod, exit.expression)) tests.push({ test: exit.expression, positive: false });
          } else if (mayLeave(mod, statement)) return undefined;
        }
        continue;
      default:
        return undefined;
    }
  }
  if (!tests.length) return 'always';
  return selectedUnder(mod, root, tests) ? 'guarded' : undefined;
}

function functionAround(mod: ModuleAnalysis, node: Ast.Node): Ast.Node | undefined {
  let around: Ast.Node | undefined = node.parent;
  while (around && !isFunctionBoundary(mod, around)) around = around.parent;
  return around;
}

/** The JSX tag a value is a prop of, or the call it is an argument of: what renders with it. The tag itself, given one. */
function receiverOf(mod: ModuleAnalysis, data: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  let node = data;
  const through = new Set<Ast.SyntaxKind>([k.JsxAttribute, k.JsxSpreadAttribute, k.JsxAttributes, k.JsxExpression, k.ParenthesizedExpression, k.NonNullExpression, k.AsExpression]);
  while (node.kind !== k.JsxOpeningElement && node.kind !== k.JsxSelfClosingElement && (through.has(node.kind) || (node.parent && through.has(node.parent.kind)))) node = node.parent;
  if (node.kind === k.JsxOpeningElement || node.kind === k.JsxSelfClosingElement) return node;
  const call = node.parent;
  return call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments.some((argument) => same(argument, node)) ? call : undefined;
}

/** `if (!todo)`, `if (!viewer || !viewer.team)`: tests alone that an object of the data is there. */
function missingData(mod: ModuleAnalysis, test: Ast.Node): boolean {
  return partsOf(mod, test, false).every((part) => {
    const inner = skipOuter(mod, part);
    return inner.kind === mod.kind.PrefixUnaryExpression && (inner as Ast.PrefixUnaryExpression).operator === mod.kind.ExclamationToken &&
      existenceTest(mod, inner) && !!queryDataIn(mod, (inner as Ast.PrefixUnaryExpression).operand);
  });
}

/**
 * Whether the `@include` of what is read under these conditions is all of them: an operation's holds every one that can be
 * computed where the query starts (`conditionOf`), a fragment's one alone, a prop (`fragmentCondition`).
 */
function selectedUnder(mod: ModuleAnalysis, root: RootIR, tests: readonly { test: Ast.Node; positive: boolean }[]): boolean {
  const parts = tests.flatMap(({ test, positive }) => {
    let inner = skipOuter(mod, test);
    while (inner.kind === mod.kind.PrefixUnaryExpression && (inner as Ast.PrefixUnaryExpression).operator === mod.kind.ExclamationToken) {
      positive = !positive;
      inner = skipOuter(mod, (inner as Ast.PrefixUnaryExpression).operand);
    }
    return partsOf(mod, inner, positive);
  });
  if (root.kind === 'operation') return parts.every((part) => canHoist(mod, skipOuter(mod, part), root, 'guard') && totalText(mod, part) !== undefined);
  const fn = mod.fragmentFns.get(root);
  return parts.length === 1 && !!fn && !!slotOf(mod, skipOuter(mod, parts[0]!), fn);
}

/** Whether an element renders its children: a host element, a context's provider, an error boundary, `<Suspense>`, `<Later>`. */
function rendersChildren(mod: ModuleAnalysis, element: Ast.JsxOpeningElement): boolean {
  const k = mod.kind;
  if (element.tagName.kind === k.Identifier && /^[a-z]/.test((element.tagName as Ast.Identifier).text)) return true;
  if (providedBy(mod, element)) return true;
  const name = nameNodeOf(mod, element.tagName);
  let symbol = name && symbolAt(mod, name);
  if (!symbol) return false;
  if (symbol.flags & mod.host.backend.sync.SymbolFlags.Alias) symbol = mod.facts.aliased(symbol);
  const { name: known, declarations } = symbol;
  if (declarations.some((declaration) => declaration.path === mod.host.generatedPath)) return OWN_RENDER_CHILDREN.has(known);
  if (RENDER_CHILDREN.has(known) && declarations.some((declaration) => isExternalPath(declaration.path) && RENDER_HOOK_PACKAGES.has(MANIFESTS.nearest(dirname(declaration.path))?.name ?? ''))) return true;
  return declarations.some((declaration) => {
    const node = declaration.resolve();
    return node?.kind === k.ClassDeclaration && (node as Ast.ClassDeclaration).members.some((member) => {
      const { name } = member as Ast.MethodDeclaration;
      return name?.kind === k.Identifier && BOUNDARY_METHODS.has((name as Ast.Identifier).text);
    });
  });
}

