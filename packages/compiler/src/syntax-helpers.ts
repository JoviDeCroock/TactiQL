/**
 * The bottom layer of a module's analysis: what it asks of the syntax of the module alone
 * (wrappers, calls, function nodes, literal keys, names), and how it reports a diagnostic.
 * Layer 1 of the chain listed at the top of analyze.ts; nothing here calls up into it.
 */
import type { Ast } from './backend.ts';
import { enrich, type Code, type Diagnostic, type ExtraArgs, type Severity } from './diagnostics.ts';
import type { AnalysisHost, FnNode } from './analyze.ts';
import { graphqlName, moduleNameOf } from './module-names.ts';
import { same } from './node-keys.ts';

export class SyntaxHelpers {
  readonly file: string;
  readonly moduleName: string;
  readonly diagnostics: Diagnostic[] = [];
  protected reported = new Map<string, Diagnostic>();
  protected readonly sourceFile: Ast.SourceFile;
  protected readonly kind: typeof Ast.SyntaxKind;

  constructor(host: AnalysisHost, sourceFile: Ast.SourceFile) {
    this.sourceFile = sourceFile;
    this.file = sourceFile.fileName;
    this.moduleName = host.moduleName(this.file);
    this.kind = host.backend.ast.SyntaxKind;
  }

  /** Parentheses, `!`, `as`, `satisfies` and `<T>`: nothing at runtime but the expression inside (see `skipOuter`). */
  protected isWrapper(node: Ast.Node): boolean {
    const k = this.kind;
    return node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression || node.kind === k.AsExpression ||
      node.kind === k.SatisfiesExpression || node.kind === k.TypeAssertionExpression;
  }

  protected skipOuter(node: Ast.Node): Ast.Node {
    const k = this.kind;
    for (;;) {
      switch (node.kind) {
        case k.ParenthesizedExpression:
        case k.NonNullExpression:
        case k.AsExpression:
        case k.SatisfiesExpression:
        case k.TypeAssertionExpression:
          node = (node as Ast.ParenthesizedExpression).expression;
          continue;
      }
      return node;
    }
  }

  protected isFunctionLiteral(node: Ast.Node): node is Ast.ArrowFunction | Ast.FunctionExpression {
    return node.kind === this.kind.ArrowFunction || node.kind === this.kind.FunctionExpression;
  }

  protected isFnNode(node: Ast.Node): node is FnNode {
    const k = this.kind;
    return (
      node.kind === k.FunctionDeclaration ||
      node.kind === k.FunctionExpression ||
      node.kind === k.ArrowFunction ||
      node.kind === k.MethodDeclaration
    );
  }

  protected isFunctionBoundary(node: Ast.Node): boolean {
    const k = this.kind;
    return (
      this.isFnNode(node) ||
      node.kind === k.Constructor ||
      node.kind === k.GetAccessor ||
      node.kind === k.SetAccessor
    );
  }

  protected isCallLike(node: Ast.Node): node is Ast.CallExpression | Ast.NewExpression {
    return node.kind === this.kind.CallExpression || node.kind === this.kind.NewExpression;
  }

  protected text(node: Ast.Node): string {
    return this.sourceFile.text.slice(node.getStart(this.sourceFile), node.end);
  }

  /** The call a member access is the callee of, e.g. `x.todos` in `x.todos({ ... })`. */
  protected callOf(access: Ast.Node): Ast.CallExpression | undefined {
    let node = access;
    let parent = node.parent;
    while (parent && this.isWrapper(parent)) {
      node = parent;
      parent = node.parent;
    }
    if (parent && parent.kind === this.kind.CallExpression && same((parent as Ast.CallExpression).expression, node)) {
      return parent as Ast.CallExpression;
    }
    return undefined;
  }

  /**
   * A member access as a callee or receiver is classified: `o.f`, `o?.f` and `o['f']`
   * (a literal key) are the same member `f` of `o`. A computed key has no name.
   */
  protected calleeMember(node: Ast.Node): { receiver: Ast.Node; name: string | undefined; nameNode: Ast.Node } | undefined {
    const k = this.kind;
    const member = this.skipOuter(node);
    if (member.kind === k.PropertyAccessExpression) {
      const access = member as Ast.PropertyAccessExpression;
      return { receiver: this.skipOuter(access.expression), name: access.name.text, nameNode: access.name };
    }
    if (member.kind !== k.ElementAccessExpression) return undefined;
    const access = member as Ast.ElementAccessExpression;
    const key = this.skipOuter(access.argumentExpression);
    return { receiver: this.skipOuter(access.expression), name: this.literalKey(key), nameNode: key };
  }

  /** A key written as a literal: `x["name"]`, `x[0]`. */
  protected literalKey(node: Ast.Node): string | undefined {
    const k = this.kind;
    node = this.skipOuter(node);
    if (node.kind === k.StringLiteral || node.kind === k.NoSubstitutionTemplateLiteral || node.kind === k.NumericLiteral) {
      return (node as Ast.StringLiteral).text;
    }
    return undefined;
  }

  /**
   * The function a function literal is returned by, through `?:`, `??`, `||` and the right of
   * `&&`: `return (todo) => ...`, `() => (todo) => ...`, `return done ? (t) => ... : (t) => ...`.
   * Not a getter's (named by `functionName`).
   */
  protected factoryOf(value: Ast.Node): FnNode | undefined {
    const k = this.kind;
    let node: Ast.Node = value;
    for (let depth = 0; node.parent && depth < 16; depth++) {
      const parent: Ast.Node = node.parent;
      if (this.isWrapper(parent) || (parent.kind === k.ConditionalExpression && !same((parent as Ast.ConditionalExpression).condition, node))) {
        node = parent;
        continue;
      }
      if (parent.kind === k.BinaryExpression) {
        const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
        if (operator !== k.QuestionQuestionToken && operator !== k.BarBarToken &&
            !(operator === k.AmpersandAmpersandToken && same((parent as Ast.BinaryExpression).right, node))) return undefined;
        node = parent;
        continue;
      }
      if (parent.kind === k.ArrowFunction) return same((parent as Ast.ArrowFunction).body, node) ? parent as FnNode : undefined;
      if (parent.kind !== k.ReturnStatement) return undefined;
      let owner: Ast.Node | undefined = parent.parent;
      while (owner && !this.isFunctionBoundary(owner)) owner = owner.parent;
      return owner && this.isFnNode(owner) ? owner : undefined;
    }
    return undefined;
  }

  /** A class member's name that is no property name, for its fragment: `#title` as `title`, `[renderRow]` (a symbol) as `renderRow`. */
  protected memberSpelling(name: Ast.Node): string | undefined {
    const k = this.kind;
    if (name.kind === k.PrivateIdentifier) return (name as Ast.PrivateIdentifier).text.slice(1);
    if (name.kind !== k.ComputedPropertyName) return undefined;
    const key = this.skipOuter((name as Ast.ComputedPropertyName).expression);
    return key.kind === k.Identifier || key.kind === k.PropertyAccessExpression ? this.text(key).replace(/\W+/g, '_') : undefined;
  }

  /**
   * `${module}_${name}`, or the module's name for a function named as the module or as its file
   * (`Page` in `pages/Page.tsx`, named `pages_Page`): `pages_PageQuery`, as `PageQuery` was
   * before the module's name took a directory.
   */
  protected qualifiedName(name: string | undefined): string {
    const safe = name && graphqlName(name);
    return !safe || safe === this.moduleName || safe === moduleNameOf(this.file) ? this.moduleName : `${this.moduleName}_${safe}`;
  }

  /**
   * Builds a diagnostic for a range of this module's source. A code with several causes
   * names the recipe for this one (`extra.recipe`); an empty code is a position only.
   */
  diagnostic<C extends Code | ''>(severity: Severity, code: C, start: number, end: number, message: string, ...[extra]: ExtraArgs<C>): Diagnostic {
    const position = this.sourceFile.getLineAndCharacterOfPosition(start);
    const diagnostic: Diagnostic = { severity, code, message, file: this.file, start, end, line: position.line + 1, column: position.character + 1 };
    for (const [key, value] of Object.entries(extra ?? {})) if (value !== undefined) Object.assign(diagnostic, { [key]: value });
    return enrich(diagnostic);
  }

  protected report<C extends Code>(severity: Severity, code: C, node: Ast.Node, message: string, ...extra: ExtraArgs<C>): Diagnostic {
    const start = node.getStart(this.sourceFile);
    const id = `${code}:${start}:${node.end}`;
    const previous = this.reported.get(id);
    if (previous) return previous;
    const diagnostic = this.diagnostic(severity, code, start, node.end, message, ...extra);
    this.reported.set(id, diagnostic);
    this.diagnostics.push(diagnostic);
    return diagnostic;
  }

  get sourceText(): string {
    return this.sourceFile.text;
  }

  /**
   * Where module-level declarations can be inserted without changing line numbers or
   * meaning: after the directive prologue ("use client"), and otherwise right before
   * the first statement, so a leading shebang or pragma comment such as
   * `@jsxImportSource` stays the first thing in the file.
   */
  get insertion(): { at: number; before: string; after: string } {
    const statements = this.sourceFile.statements;
    let prologue: Ast.Node | undefined;
    for (const statement of statements) {
      const expression = (statement as Ast.ExpressionStatement).expression;
      if (statement.kind !== this.kind.ExpressionStatement || expression.kind !== this.kind.StringLiteral) break;
      prologue = statement;
    }
    if (prologue) {
      // A directive may rely on semicolon insertion; code on the same line needs a real one.
      const terminated = this.sourceFile.text[prologue.end - 1] === ';';
      return { at: prologue.end, before: terminated ? ' ' : '; ', after: '' };
    }
    const first = statements[0];
    return { at: first ? first.getStart(this.sourceFile) : this.sourceFile.text.length, before: '', after: ' ' };
  }
}
