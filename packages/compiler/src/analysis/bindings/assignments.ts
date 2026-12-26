/**
 * Bindings assigned after they are declared (`let first; first = todo`), patterns included, and calls that run once
 * however often the binding is read.
 */
import type { FnNode, OperationMeta, PagesMeta, Write } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { RESERVED } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { START_PAGES, START_QUERY } from '../../schema/codegen.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { declarationOf, rootOf, symbolReferences } from '../checker-access.ts';
import { isGlobalObject } from '../spreads/held-values.ts';
import { isFnNode, isFunctionBoundary, isFunctionLiteral, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { resolve } from '../resolution/traced-values.ts';
import { referencesIn, slotOf } from '../fragment-arguments.ts';
import { ambientOf, contextHook } from '../ambient-values.ts';
import { signalRead } from '../returns/settled-bindings.ts';
import { pureCall, pureOperands, whyNotPure } from '../hoisting/pure-calls.ts';
import { nameOfProperty } from '../module-syntax.ts';

// ---------------------------------------------------------------------------
// Writes: bindings that are assigned after their declaration
// ---------------------------------------------------------------------------

/** An assignment that leaves the value written in the target: `=`, `??=`, `||=`, `&&=`. */
export function keepsWhatIsSet(mod: ModuleAnalysis, assignment: Ast.BinaryExpression): boolean {
  const k = mod.kind;
  return [k.EqualsToken, k.QuestionQuestionEqualsToken, k.BarBarEqualsToken, k.AmpersandAmpersandEqualsToken].includes(assignment.operatorToken.kind);
}

export function isAssignment(mod: ModuleAnalysis, node: Ast.Node): node is Ast.BinaryExpression {
  const k = mod.kind;
  if (node.kind !== k.BinaryExpression) return false;
  const operator = (node as Ast.BinaryExpression).operatorToken.kind;
  return operator >= k.FirstAssignment && operator <= k.LastAssignment;
}

/** Every name this module may assign to: a cheap filter before asking the checker. */
export function assignedNames(mod: ModuleAnalysis): Set<string> {
  if (mod.writtenNames) return mod.writtenNames;
  const k = mod.kind;
  const names = new Set<string>();
  const { NodeFlags } = mod.host.backend.ast;
  const collect = (node: Ast.Node) => {
    if (node.kind === k.Identifier) names.add((node as Ast.Identifier).text);
    node.forEachChild(collect);
  };
  const visit = (node: Ast.Node) => {
    if (isAssignment(mod, node)) collect(node.left);
    else if (node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression) {
      const unary = node as Ast.PrefixUnaryExpression;
      if (unary.operator === k.PlusPlusToken || unary.operator === k.MinusMinusToken) collect(unary.operand);
    } else if (node.kind === k.ForOfStatement || node.kind === k.ForInStatement) {
      const initializer = (node as Ast.ForOfStatement).initializer;
      if (initializer.kind !== k.VariableDeclarationList) collect(initializer);
    } else if (node.kind === k.VariableDeclarationList && !(node.flags & (NodeFlags.Let | NodeFlags.Const | NodeFlags.Using))) {
      // `var` may declare the same binding again, which assigns it.
      for (const declaration of (node as Ast.VariableDeclarationList).declarations) collect(declaration.name);
    }
    node.forEachChild(visit);
  };
  mod.sourceFile.forEachChild(visit);
  return (mod.writtenNames = names);
}

/** How the binding a declaration name introduces is written after it is declared. */
export function writesOf(mod: ModuleAnalysis, name: Ast.Node): readonly Write[] {
  if (name.kind !== mod.kind.Identifier || !assignedNames(mod).has((name as Ast.Identifier).text)) return [];
  if (isConstName(mod, name)) return [];
  const key = keyOf(name);
  const known = mod.writes.get(key);
  if (known) return known;
  const out: Write[] = [];
  const symbol = mod.checker.getSymbolAtLocation(name);
  if (symbol) {
    for (const handle of symbolReferences(mod, symbol)) {
      const reference = handle.resolve();
      if (reference && !same(reference, name)) classifyWrite(mod, reference, out);
    }
  }
  mod.writes.set(key, out);
  return out;
}

/** A name declared by `const` (or `using`), possibly inside a destructuring pattern. */
export function isConstName(mod: ModuleAnalysis, name: Ast.Node): boolean {
  const k = mod.kind;
  let node = name.parent;
  while (node && (node.kind === k.BindingElement || node.kind === k.ObjectBindingPattern || node.kind === k.ArrayBindingPattern)) node = node.parent;
  if (!node || node.kind !== k.VariableDeclaration) return false;
  const list = node.parent;
  const { NodeFlags } = mod.host.backend.ast;
  return !!list && list.kind === k.VariableDeclarationList && !!(list.flags & (NodeFlags.Const | NodeFlags.Using));
}

/** An imported binding declared with `let` or `var`, which its own module may change. */
export function importedLet(mod: ModuleAnalysis, expression: Ast.Node): string | undefined {
  const k = mod.kind;
  let found: string | undefined;
  const visit = (node: Ast.Node) => {
    if (found) return;
    if (node.kind === k.Identifier) {
      const parent = node.parent;
      if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
      const declaration = declarationOf(mod, node);
      // (A global the language declares with `var`, `Number` of `Number(x)`, is not a module's.)
      if (declaration && declaration.getSourceFile().fileName !== mod.file && declaration.kind === k.VariableDeclaration &&
          !isConstName(mod, (declaration as Ast.VariableDeclaration).name) && !isGlobalObject(mod, node, (node as Ast.Identifier).text)) {
        found = textOf(mod, node);
      }
      return;
    }
    node.forEachChild(visit);
  };
  visit(expression);
  return found;
}

/** The first call in an expression, outside the functions written in it. */
/**
 * The first part of a fragment's argument that is neither a constant nor a value every
 * query can compute (see `ambientOf`): a call, or a name, `prop` when it is a parameter
 * of the fragment's function. For TACTIQL1005.
 */
/**
 * Schema data an argument is computed from (`query.viewer` in `const n = query.viewer?.name.length`):
 * the reads in the expression, and in the initializers of this module's consts it reads.
 */
export function queryDataIn(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): Ast.Node | undefined {
  const k = mod.kind;
  let found: Ast.Node | undefined;
  const visit = (node: Ast.Node): void => {
    if (found || isFunctionLiteral(mod, node)) return;
    if ((node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.CallExpression) &&
        carriedAt(mod, node).length && resolve(mod, node).targets.length) {
      found = node;
      return;
    }
    if (node.kind === k.Identifier && depth < 3) {
      const declaration = declarationOf(mod, node as Ast.Identifier);
      // (A name taken out of data, `const { name: text } = query.viewer`, is read from what it is taken out of.)
      let from: Ast.Node | undefined = declaration;
      while (from?.kind === k.BindingElement) from = from.parent.parent;
      const initializer = from?.kind === k.VariableDeclaration && from.getSourceFile().fileName === mod.file
        ? (from as Ast.VariableDeclaration).initializer : undefined;
      if (initializer) found = queryDataIn(mod, initializer, depth + 1);
      return;
    }
    node.forEachChild(visit);
  };
  visit(expression);
  return found;
}

/** The name of a `let` or `var` at the top of a module, this one or the one it is imported from, that `node` reads. */
export function moduleLet(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  const root = rootOf(mod, node);
  if (root.kind !== k.Identifier || isGlobalObject(mod, root, (root as Ast.Identifier).text)) return undefined;
  const declaration = declarationOf(mod, root as Ast.Identifier);
  if (declaration?.kind !== k.VariableDeclaration || isConstName(mod, (declaration as Ast.VariableDeclaration).name)) return undefined;
  return declaration.parent?.parent?.parent?.kind === k.SourceFile ? (root as Ast.Identifier).text : undefined;
}

/** A const of this module an argument reads that is declared after the query starts, in the same function. */
export function declaredAfter(mod: ModuleAnalysis, expression: Ast.Node, meta: OperationMeta): Ast.VariableDeclaration | undefined {
  for (const reference of referencesIn(mod, expression)) {
    const root = rootOf(mod, reference);
    const declaration = root.kind === mod.kind.Identifier ? declarationOf(mod, root as Ast.Identifier) : undefined;
    if (declaration?.kind !== mod.kind.VariableDeclaration || declaration.getSourceFile().fileName !== mod.file) continue;
    if (declaration.getStart(mod.sourceFile) > meta.callStart && meta.boundary && within(declaration, meta.boundary)) return declaration as Ast.VariableDeclaration;
  }
  return undefined;
}

export function unknownLeaf(mod: ModuleAnalysis, expression: Ast.Node, fn: FnNode | undefined): { node: Ast.Node; prop: boolean } | undefined {
  const call = firstCall(mod, expression);
  for (const reference of referencesIn(mod, expression)) {
    if (call && within(reference, call)) continue;
    const ambient = ambientOf(mod, reference);
    if (ambient && !('fail' in ambient)) continue;
    // A `const` of a literal is a constant.
    const root = rootOf(mod, reference);
    const declaration = root.kind === mod.kind.Identifier ? declarationOf(mod, root as Ast.Identifier) : undefined;
    const initializer = declaration?.kind === mod.kind.VariableDeclaration && isConstName(mod, (declaration as Ast.VariableDeclaration).name)
      ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    if (initializer && isLiteralish(mod, initializer)) continue;
    const prop = !!fn && !!slotOf(mod, reference, fn);
    return { node: reference, prop };
  }
  return call && !signalRead(mod, call as Ast.CallExpression) && !contextHook(mod, call as Ast.CallExpression) ? { node: call, prop: false } : undefined;
}

/** A literal, under parentheses and `as`. */
export function isLiteralish(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const inner = skipOuter(mod, node);
  return inner.kind === k.StringLiteral || inner.kind === k.NumericLiteral || inner.kind === k.NoSubstitutionTemplateLiteral ||
    inner.kind === k.TrueKeyword || inner.kind === k.FalseKeyword || inner.kind === k.NullKeyword;
}

export function firstCall(mod: ModuleAnalysis, expression: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  let found: Ast.Node | undefined;
  const visit = (node: Ast.Node) => {
    if (found || isFnNode(mod, node)) return;
    if ((node.kind === k.CallExpression || node.kind === k.NewExpression || node.kind === k.TaggedTemplateExpression) && !signalRead(mod, node)) {
      found = node;
      return;
    }
    node.forEachChild(visit);
  };
  visit(expression);
  return found;
}

/**
 * The first call in an expression that is not computed where the query starts: not a signal's read and not one of the
 * language's conversions (`pureCall`), whose operands are looked in. Outside the functions written in it.
 */
export function firstImpureCall(mod: ModuleAnalysis, expression: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  let found: Ast.Node | undefined;
  const visit = (node: Ast.Node) => {
    if (found || isFnNode(mod, node)) return;
    if ((node.kind === k.CallExpression || node.kind === k.NewExpression || node.kind === k.TaggedTemplateExpression) && !signalRead(mod, node)) {
      if (!pureCall(mod, node)) {
        found = node;
        return;
      }
      for (const operand of pureOperands(mod, node as Ast.CallExpression)) visit(operand);
      return;
    }
    node.forEachChild(visit);
  };
  visit(expression);
  return found;
}

/** The call a message says to compute a value before, by the kind of query: a feed's `startPages()`, `api.query()`, `startQuery()`. */
export function startName(mod: ModuleAnalysis, pages: PagesMeta | undefined): string {
  return pages?.kind === 'pages' ? `${START_PAGES}()` : pages?.kind === 'adhoc' ? 'api.query()' : `${START_QUERY}()`;
}

/** The page function of a feed, the function of api.query() or the definition a node is in, if any. */
export function pagesAround(mod: ModuleAnalysis, node: Ast.Node): PagesMeta | undefined {
  for (const meta of mod.operationMeta.values()) if (meta.pages && within(node, meta.pages.page)) return meta.pages;
  return undefined;
}

/** TACTIQL1004 for an argument that calls a function: compute it first, then pass the result. */
export function callNotHoisted(mod: ModuleAnalysis, expression: Ast.Node, call: Ast.Node, hint: string, kind: 'pages' | 'adhoc' | undefined): void {
  const text = textOf(mod, expression);
  const callee = textOf(mod, (call as Ast.CallExpression).expression ?? (call as Ast.TaggedTemplateExpression).tag);
  // Named after the argument (a GraphQL name), unless the expression already uses it.
  const name = /^[A-Za-z_]\w*$/.test(hint) && !new RegExp(`\\b${hint}\\b`).test(text) && !RESERVED.has(hint) ? hint : `${/^[A-Za-z_]\w*$/.test(hint) ? hint : 'value'}Value`;
  // Named by the kind of query it is in: a feed's page, an api.query() call, a startQuery().
  const when = kind === 'pages' ? 'a page is requested' : kind === 'adhoc' ? 'api.query() is called' : `${START_QUERY}() runs`;
  const before = startName(mod, kind ? ({ kind } as PagesMeta) : undefined);
  const start = kind === 'adhoc' ? 'api.query((query) => ...)' : `const query = ${before}`;
  // One of the language's conversions on what it cannot take: why, then the rule.
  const why = whyNotPure(mod, call);
  reportAt(mod, 'error', codes.notHoistable, expression,
    `"${text}" must be known when ${when}, but it calls ${callee}()${why ? `: ${why}` : ''}. Of calls, only the language's conversions ` +
    'of strings, numbers and booleans are computed where the query starts (Number(x), parseInt(x), Math.max(a, b), text.trim(), n.toFixed(2)). ' +
    `Compute the value before ${before} (const ${name} = ${text};) and pass ${name} instead.`,
    {
      example: {
        before: `${start};\n... { ${hint}: ${text} } ...`,
        after: `const ${name} = ${text};\n${start};\n... { ${hint === name ? name : `${hint}: ${name}`} } ...`,
        note: 'When it needs data of this query, read that in a child component with a query of its own, and pass it as a prop.',
      },
      recipe: 'compute-before-call',
    });
}

/** The first binding in an expression that is assigned after it is declared, if any. */
export function reassignedBinding(mod: ModuleAnalysis, expression: Ast.Node): Ast.Identifier | undefined {
  const k = mod.kind;
  let found: Ast.Identifier | undefined;
  const visit = (node: Ast.Node) => {
    if (found) return;
    if (node.kind === k.Identifier) {
      const declaration = declarationOf(mod, node);
      const name = declaration && (declaration as Ast.VariableDeclaration).name;
      if (
        declaration &&
        name &&
        declaration.getSourceFile().fileName === mod.file &&
        (declaration.kind === k.VariableDeclaration || declaration.kind === k.BindingElement || declaration.kind === k.Parameter) &&
        writesOf(mod, name).length
      ) {
        found = node as Ast.Identifier;
      }
      return;
    }
    // Only the object of `a.b` is a binding; `b` is a property name.
    if (node.kind === k.PropertyAccessExpression) return visit((node as Ast.PropertyAccessExpression).expression);
    if (isFunctionBoundary(mod, node)) return;
    node.forEachChild(visit);
  };
  visit(expression);
  return found;
}

/** Adds what a reference to a binding writes to it, if it is written there at all. */
export function classifyWrite(mod: ModuleAnalysis, reference: Ast.Node, out: Write[]): void {
  const k = mod.kind;
  let node = reference;
  let parent = node.parent;
  while (
    parent &&
    (parent.kind === k.ParenthesizedExpression ||
      parent.kind === k.NonNullExpression ||
      parent.kind === k.AsExpression ||
      parent.kind === k.SatisfiesExpression ||
      parent.kind === k.TypeAssertionExpression)
  ) {
    node = parent;
    parent = node.parent;
  }
  if (parent && isAssignment(mod, parent) && same(parent.left, node)) {
    const operator = parent.operatorToken.kind;
    // Arithmetic and concatenation (`+=`) cannot produce schema objects.
    if (
      operator === k.EqualsToken ||
      operator === k.QuestionQuestionEqualsToken ||
      operator === k.BarBarEqualsToken ||
      operator === k.AmpersandAmpersandEqualsToken
    ) {
      out.push({ kind: 'value', node: parent.right });
    } else {
      out.push({ kind: 'other', node: parent });
    }
    // `[x = fallback] = list`: the default is one value, the element another.
    if (operator === k.EqualsToken) destructuredWrite(mod, parent, reference, out);
    return;
  }
  if (
    parent &&
    (parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression) &&
    ((parent as Ast.PrefixUnaryExpression).operator === k.PlusPlusToken || (parent as Ast.PrefixUnaryExpression).operator === k.MinusMinusToken)
  ) {
    out.push({ kind: 'other', node: parent });
    return;
  }
  if (parent && parent.kind === k.ForInStatement && same((parent as Ast.ForInStatement).initializer, node)) {
    out.push({ kind: 'other', node: parent });
    return;
  }
  // `var t = a; var t = b;`: every declaration after the first assigns the same binding.
  if (parent && parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).name, node)) {
    const declaration = parent as Ast.VariableDeclaration;
    if (declaration.initializer) out.push({ kind: 'value', node: declaration.initializer });
    else if (declaration.parent?.parent?.kind === k.ForOfStatement) {
      out.push({ kind: 'element', source: (declaration.parent.parent as Ast.ForOfStatement).expression });
    } else if (declaration.parent?.parent?.kind === k.ForInStatement) out.push({ kind: 'other', node: declaration });
    return;
  }
  if (parent && (parent.kind === k.BindingElement) && isVarRedeclaration(mod, parent)) {
    out.push({ kind: 'opaque', node: reference });
    return;
  }
  destructuredWrite(mod, node, reference, out);
}

/** A binding element of a `var` pattern (`var { t } = view`), which may declare a binding again. */
function isVarRedeclaration(mod: ModuleAnalysis, element: Ast.Node): boolean {
  const k = mod.kind;
  let node: Ast.Node | undefined = element;
  while (node && (node.kind === k.BindingElement || node.kind === k.ObjectBindingPattern || node.kind === k.ArrayBindingPattern)) node = node.parent;
  return !!node && node.kind === k.VariableDeclaration && !isConstName(mod, (node as Ast.VariableDeclaration).name) &&
    !!node.parent && !(node.parent.flags & mod.host.backend.ast.NodeFlags.Let);
}

/** `({ a: x } = value)`, `[x] = list`, `for (x of list)`: what `x` gets out of a pattern. */
function destructuredWrite(mod: ModuleAnalysis, start: Ast.Node, reference: Ast.Node, out: Write[]): void {
  const k = mod.kind;
  // From the binding up to the pattern: property names, or null for list elements.
  const steps: (string | null)[] = [];
  let opaque = false;
  let node = start;
  for (;;) {
    const parent = node.parent;
    if (!parent) return;
    if (parent.kind === k.ShorthandPropertyAssignment && same((parent as Ast.ShorthandPropertyAssignment).name, node)) {
      const fallback = (parent as Ast.ShorthandPropertyAssignment).objectAssignmentInitializer;
      if (fallback) out.push({ kind: 'value', node: fallback });
      steps.push((node as Ast.Identifier).text);
      node = parent.parent;
    } else if (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, node)) {
      const name = nameOfProperty(mod, (parent as Ast.PropertyAssignment).name);
      if (name === undefined) opaque = true;
      steps.push(name ?? '');
      node = parent.parent;
    } else if (parent.kind === k.SpreadAssignment) {
      opaque = true; // `{ ...rest } = value`: a copy of the remaining properties
      node = parent.parent;
    } else if (parent.kind === k.SpreadElement || parent.kind === k.ArrayLiteralExpression) {
      steps.push(null);
      node = parent.kind === k.SpreadElement ? parent.parent : parent;
    } else if (isAssignment(mod, parent) && parent.operatorToken.kind === k.EqualsToken && same(parent.left, node)) {
      if (!steps.length) return; // a plain assignment, handled by the caller
      return pushPatternWrite(mod, steps.reverse(), parent.right, reference, opaque, out);
    } else if (parent.kind === k.ForOfStatement && same((parent as Ast.ForOfStatement).initializer, node)) {
      return pushPatternWrite(mod, [null, ...steps.reverse()], (parent as Ast.ForOfStatement).expression, reference, opaque, out);
    } else {
      return; // a read
    }
    if (!node) return;
  }
}

function pushPatternWrite(mod: ModuleAnalysis, steps: (string | null)[], source: Ast.Node, at: Ast.Node, opaque: boolean, out: Write[]): void {
  const names = steps.filter((step) => step !== null);
  if (opaque || names.length > 1 || (names.length === 1 && steps[0] === null)) out.push({ kind: 'opaque', node: at });
  else if (names.length === 1) out.push({ kind: 'member', source, name: names[0]!, at });
  else out.push({ kind: 'element', source });
}

