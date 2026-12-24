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
import { Expressions } from '../resolution/expressions.ts';

export abstract class Assignments extends Expressions {
  /** Names this module assigns to anywhere; bindings with other names are never written. */
  private writtenNames: Set<string> | undefined;
  private writes = new Map<string, readonly Write[]>();

  // ---------------------------------------------------------------------------
  // Writes: bindings that are assigned after their declaration
  // ---------------------------------------------------------------------------

  /** An assignment that leaves the value written in the target: `=`, `??=`, `||=`, `&&=`. */
  protected keepsWhatIsSet(assignment: Ast.BinaryExpression): boolean {
    const k = this.kind;
    return [k.EqualsToken, k.QuestionQuestionEqualsToken, k.BarBarEqualsToken, k.AmpersandAmpersandEqualsToken].includes(assignment.operatorToken.kind);
  }

  protected isAssignment(node: Ast.Node): node is Ast.BinaryExpression {
    const k = this.kind;
    if (node.kind !== k.BinaryExpression) return false;
    const operator = (node as Ast.BinaryExpression).operatorToken.kind;
    return operator >= k.FirstAssignment && operator <= k.LastAssignment;
  }

  /** Every name this module may assign to: a cheap filter before asking the checker. */
  protected assignedNames(): Set<string> {
    if (this.writtenNames) return this.writtenNames;
    const k = this.kind;
    const names = new Set<string>();
    const { NodeFlags } = this.host.backend.ast;
    const collect = (node: Ast.Node) => {
      if (node.kind === k.Identifier) names.add((node as Ast.Identifier).text);
      node.forEachChild(collect);
    };
    const visit = (node: Ast.Node) => {
      if (this.isAssignment(node)) collect(node.left);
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
    this.sourceFile.forEachChild(visit);
    return (this.writtenNames = names);
  }

  /** How the binding a declaration name introduces is written after it is declared. */
  protected writesOf(name: Ast.Node): readonly Write[] {
    if (name.kind !== this.kind.Identifier || !this.assignedNames().has((name as Ast.Identifier).text)) return [];
    if (this.isConstName(name)) return [];
    const key = keyOf(name);
    const known = this.writes.get(key);
    if (known) return known;
    const out: Write[] = [];
    const symbol = this.checker.getSymbolAtLocation(name);
    if (symbol) {
      for (const handle of this.referencesTo(symbol)) {
        const reference = handle.resolve();
        if (reference && !same(reference, name)) this.classifyWrite(reference, out);
      }
    }
    this.writes.set(key, out);
    return out;
  }

  /** A name declared by `const` (or `using`), possibly inside a destructuring pattern. */
  protected isConstName(name: Ast.Node): boolean {
    const k = this.kind;
    let node = name.parent;
    while (node && (node.kind === k.BindingElement || node.kind === k.ObjectBindingPattern || node.kind === k.ArrayBindingPattern)) node = node.parent;
    if (!node || node.kind !== k.VariableDeclaration) return false;
    const list = node.parent;
    const { NodeFlags } = this.host.backend.ast;
    return !!list && list.kind === k.VariableDeclarationList && !!(list.flags & (NodeFlags.Const | NodeFlags.Using));
  }

  /** An imported binding declared with `let` or `var`, which its own module may change. */
  protected importedLet(expression: Ast.Node): string | undefined {
    const k = this.kind;
    let found: string | undefined;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
        const declaration = this.declarationOf(node);
        // (A global the language declares with `var`, `Number` of `Number(x)`, is not a module's.)
        if (declaration && declaration.getSourceFile().fileName !== this.file && declaration.kind === k.VariableDeclaration &&
            !this.isConstName((declaration as Ast.VariableDeclaration).name) && !this.isGlobalObject(node, (node as Ast.Identifier).text)) {
          found = this.text(node);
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
  protected queryDataIn(expression: Ast.Node, depth = 0): Ast.Node | undefined {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (found || this.isFunctionLiteral(node)) return;
      if ((node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.CallExpression) &&
          this.carriedAt(node).length && this.resolve(node).targets.length) {
        found = node;
        return;
      }
      if (node.kind === k.Identifier && depth < 3) {
        const declaration = this.declarationOf(node as Ast.Identifier);
        // (A name taken out of data, `const { name: text } = query.viewer`, is read from what it is taken out of.)
        let from: Ast.Node | undefined = declaration;
        while (from?.kind === k.BindingElement) from = from.parent.parent;
        const initializer = from?.kind === k.VariableDeclaration && from.getSourceFile().fileName === this.file
          ? (from as Ast.VariableDeclaration).initializer : undefined;
        if (initializer) found = this.queryDataIn(initializer, depth + 1);
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** The name of a `let` or `var` at the top of a module, this one or the one it is imported from, that `node` reads. */
  protected moduleLet(node: Ast.Node): string | undefined {
    const k = this.kind;
    const root = this.rootOf(node);
    if (root.kind !== k.Identifier || this.isGlobalObject(root, (root as Ast.Identifier).text)) return undefined;
    const declaration = this.declarationOf(root as Ast.Identifier);
    if (declaration?.kind !== k.VariableDeclaration || this.isConstName((declaration as Ast.VariableDeclaration).name)) return undefined;
    return declaration.parent?.parent?.parent?.kind === k.SourceFile ? (root as Ast.Identifier).text : undefined;
  }

  /** A const of this module an argument reads that is declared after the query starts, in the same function. */
  protected declaredAfter(expression: Ast.Node, meta: OperationMeta): Ast.VariableDeclaration | undefined {
    for (const reference of this.referencesIn(expression)) {
      const root = this.rootOf(reference);
      const declaration = root.kind === this.kind.Identifier ? this.declarationOf(root as Ast.Identifier) : undefined;
      if (declaration?.kind !== this.kind.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) continue;
      if (declaration.getStart(this.sourceFile) > meta.callStart && meta.boundary && within(declaration, meta.boundary)) return declaration as Ast.VariableDeclaration;
    }
    return undefined;
  }

  protected unknownLeaf(expression: Ast.Node, fn: FnNode | undefined): { node: Ast.Node; prop: boolean } | undefined {
    const call = this.firstCall(expression);
    for (const reference of this.referencesIn(expression)) {
      if (call && within(reference, call)) continue;
      const ambient = this.ambientOf(reference);
      if (ambient && !('fail' in ambient)) continue;
      // A `const` of a literal is a constant.
      const root = this.rootOf(reference);
      const declaration = root.kind === this.kind.Identifier ? this.declarationOf(root as Ast.Identifier) : undefined;
      const initializer = declaration?.kind === this.kind.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (initializer && this.isLiteralish(initializer)) continue;
      const prop = !!fn && !!this.slotOf(reference, fn);
      return { node: reference, prop };
    }
    return call && !this.signalRead(call as Ast.CallExpression) && !this.contextHook(call as Ast.CallExpression) ? { node: call, prop: false } : undefined;
  }

  /** A literal, under parentheses and `as`. */
  protected isLiteralish(node: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    return inner.kind === k.StringLiteral || inner.kind === k.NumericLiteral || inner.kind === k.NoSubstitutionTemplateLiteral ||
      inner.kind === k.TrueKeyword || inner.kind === k.FalseKeyword || inner.kind === k.NullKeyword;
  }

  protected firstCall(expression: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node) => {
      if (found || this.isFnNode(node)) return;
      if ((node.kind === k.CallExpression || node.kind === k.NewExpression || node.kind === k.TaggedTemplateExpression) && !this.signalRead(node)) {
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
  protected firstImpureCall(expression: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node) => {
      if (found || this.isFnNode(node)) return;
      if ((node.kind === k.CallExpression || node.kind === k.NewExpression || node.kind === k.TaggedTemplateExpression) && !this.signalRead(node)) {
        if (!this.pureCall(node)) {
          found = node;
          return;
        }
        for (const operand of this.pureOperands(node as Ast.CallExpression)) visit(operand);
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** The call a message says to compute a value before, by the kind of query: a feed's `startPages()`, `api.query()`, `startQuery()`. */
  protected startName(pages: PagesMeta | undefined): string {
    return pages?.kind === 'pages' ? `${START_PAGES}()` : pages?.kind === 'adhoc' ? 'api.query()' : `${START_QUERY}()`;
  }

  /** The page function of a feed, the function of api.query() or the definition a node is in, if any. */
  protected pagesAround(node: Ast.Node): PagesMeta | undefined {
    for (const meta of this.operationMeta.values()) if (meta.pages && within(node, meta.pages.page)) return meta.pages;
    return undefined;
  }

  /** TACTIQL1004 for an argument that calls a function: compute it first, then pass the result. */
  protected callNotHoisted(expression: Ast.Node, call: Ast.Node, hint: string, kind: 'pages' | 'adhoc' | undefined): void {
    const text = this.text(expression);
    const callee = this.text((call as Ast.CallExpression).expression ?? (call as Ast.TaggedTemplateExpression).tag);
    // Named after the argument (a GraphQL name), unless the expression already uses it.
    const name = /^[A-Za-z_]\w*$/.test(hint) && !new RegExp(`\\b${hint}\\b`).test(text) && !RESERVED.has(hint) ? hint : `${/^[A-Za-z_]\w*$/.test(hint) ? hint : 'value'}Value`;
    // Named by the kind of query it is in: a feed's page, an api.query() call, a startQuery().
    const when = kind === 'pages' ? 'a page is requested' : kind === 'adhoc' ? 'api.query() is called' : `${START_QUERY}() runs`;
    const before = this.startName(kind ? ({ kind } as PagesMeta) : undefined);
    const start = kind === 'adhoc' ? 'api.query((query) => ...)' : `const query = ${before}`;
    // One of the language's conversions on what it cannot take: why, then the rule.
    const why = this.whyNotPure(call);
    this.report('error', codes.notHoistable, expression,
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
  protected reassignedBinding(expression: Ast.Node): Ast.Identifier | undefined {
    const k = this.kind;
    let found: Ast.Identifier | undefined;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (node.kind === k.Identifier) {
        const declaration = this.declarationOf(node);
        const name = declaration && (declaration as Ast.VariableDeclaration).name;
        if (
          declaration &&
          name &&
          declaration.getSourceFile().fileName === this.file &&
          (declaration.kind === k.VariableDeclaration || declaration.kind === k.BindingElement || declaration.kind === k.Parameter) &&
          this.writesOf(name).length
        ) {
          found = node as Ast.Identifier;
        }
        return;
      }
      // Only the object of `a.b` is a binding; `b` is a property name.
      if (node.kind === k.PropertyAccessExpression) return visit((node as Ast.PropertyAccessExpression).expression);
      if (this.isFunctionBoundary(node)) return;
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** Adds what a reference to a binding writes to it, if it is written there at all. */
  protected classifyWrite(reference: Ast.Node, out: Write[]): void {
    const k = this.kind;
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
    if (parent && this.isAssignment(parent) && same(parent.left, node)) {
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
      if (operator === k.EqualsToken) this.destructuredWrite(parent, reference, out);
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
    if (parent && (parent.kind === k.BindingElement) && this.isVarRedeclaration(parent)) {
      out.push({ kind: 'opaque', node: reference });
      return;
    }
    this.destructuredWrite(node, reference, out);
  }

  /** A binding element of a `var` pattern (`var { t } = view`), which may declare a binding again. */
  private isVarRedeclaration(element: Ast.Node): boolean {
    const k = this.kind;
    let node: Ast.Node | undefined = element;
    while (node && (node.kind === k.BindingElement || node.kind === k.ObjectBindingPattern || node.kind === k.ArrayBindingPattern)) node = node.parent;
    return !!node && node.kind === k.VariableDeclaration && !this.isConstName((node as Ast.VariableDeclaration).name) &&
      !!node.parent && !(node.parent.flags & this.host.backend.ast.NodeFlags.Let);
  }

  /** `({ a: x } = value)`, `[x] = list`, `for (x of list)`: what `x` gets out of a pattern. */
  private destructuredWrite(start: Ast.Node, reference: Ast.Node, out: Write[]): void {
    const k = this.kind;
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
        const name = this.nameOfProperty((parent as Ast.PropertyAssignment).name);
        if (name === undefined) opaque = true;
        steps.push(name ?? '');
        node = parent.parent;
      } else if (parent.kind === k.SpreadAssignment) {
        opaque = true; // `{ ...rest } = value`: a copy of the remaining properties
        node = parent.parent;
      } else if (parent.kind === k.SpreadElement || parent.kind === k.ArrayLiteralExpression) {
        steps.push(null);
        node = parent.kind === k.SpreadElement ? parent.parent : parent;
      } else if (this.isAssignment(parent) && parent.operatorToken.kind === k.EqualsToken && same(parent.left, node)) {
        if (!steps.length) return; // a plain assignment, handled by the caller
        return this.pushPatternWrite(steps.reverse(), parent.right, reference, opaque, out);
      } else if (parent.kind === k.ForOfStatement && same((parent as Ast.ForOfStatement).initializer, node)) {
        return this.pushPatternWrite([null, ...steps.reverse()], (parent as Ast.ForOfStatement).expression, reference, opaque, out);
      } else {
        return; // a read
      }
      if (!node) return;
    }
  }

  private pushPatternWrite(steps: (string | null)[], source: Ast.Node, at: Ast.Node, opaque: boolean, out: Write[]): void {
    const names = steps.filter((step) => step !== null);
    if (opaque || names.length > 1 || (names.length === 1 && steps[0] === null)) out.push({ kind: 'opaque', node: at });
    else if (names.length === 1) out.push({ kind: 'member', source, name: names[0]!, at });
    else out.push({ kind: 'element', source });
  }
}
