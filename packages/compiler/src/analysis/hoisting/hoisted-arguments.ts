/**
 * Arguments computed before the start of a query (`canHoist`): which expressions can move there, and why one cannot.
 */
import type { FnNode, OperationMeta, WriteRule } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import type { Ast } from '../../checker/backend.ts';
import type { OperationIR } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { PageParameters } from './page-parameters.ts';

export abstract class HoistedArguments extends PageParameters {
  private hoistable = new Map<string, boolean>();
  /** Whether the `this` an `api.query()` callback reads is the one where the call is made, and that is the instance of a class or an object literal. */
  protected abstract copiedThis(callback: FnNode): boolean;
  /** A member of a module-level `const` of the project (`page.limit`, `SIZES['large']`), not a signal's value: the same object wherever it is read, like the const itself (in `ArgumentSites`). */
  protected abstract moduleConstMember(node: Ast.Node): boolean;
  /** Whether `node` reads a property of (or tests a key in) a name an `api.query()` callback uses whole: the object is not copied at the call, so what the property is when the read runs is not what it was then. */
  protected abstract readsWholeCapture(node: Ast.Node, meta: OperationMeta): boolean;
  /** The function or class member whose `this` a node sees: the nearest one around it that is not an arrow function (arrows see the `this` around them), or the module. */
  protected abstract thisOwner(node: Ast.Node): Ast.Node;

  // ---------------------------------------------------------------------------
  // Hoisting: expressions that become operation variables
  // ---------------------------------------------------------------------------

  /**
   * Whether an expression can be evaluated where the query starts: it must be free of
   * side effects (no calls or assignments) and only use bindings that exist by then,
   * and nothing may change it before the read, by the rule for an argument or a guard
   * (see `writtenAfter`).
   */
  protected canHoist(expression: Ast.Node, operation: OperationIR, rule: WriteRule = 'argument'): boolean {
    if (this.isInPlace(expression, operation)) return true;
    const cacheKey = `${keyOf(expression)}@${operation.name}:${rule}`;
    let result = this.hoistable.get(cacheKey);
    if (result === undefined) {
      const meta = this.operationMeta.get(operation)!;
      // `api.query()` computes its variables when the call runs, before the callback reads
      // them. A read of its result after the call is as any other read after a query started.
      result = this.checkHoist(expression, meta) && (this.inAdhocCallback(expression, meta) || !this.writtenAfter(expression, meta, rule));
      // A guard is evaluated twice: in the call that starts the query and where the code tests it. A getter may
      // answer the second time otherwise and the code read a field the request left out: such a guard is not
      // written into the call, and what it guards is fetched whatever it answers (QA13 #16). A signal's
      // `value` is state, the same in one render.
      if (result && rule === 'guard' && this.readsGetter(expression)) result = false;
      this.hoistable.set(cacheKey, result);
    }
    return result;
  }

  /** Whether an expression reads a property through a getter (`get open() { ... }`), other than a signal's value. */
  private readsGetter(expression: Ast.Node): boolean {
    const k = this.kind;
    let found = false;
    const visit = (node: Ast.Node): void => {
      if (found || this.isFunctionLiteral(node)) return;
      if (node.kind === k.PropertyAccessExpression && !this.signalRead(node)) {
        const symbol = this.symbolAt((node as Ast.PropertyAccessExpression).name);
        if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.GetAccessor) found = true;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /**
   * Arguments of a mutation or subscription call are evaluated where they are written,
   * once, when the call runs; nothing about them needs to be known earlier.
   */
  protected isInPlace(expression: Ast.Node, operation: OperationIR): boolean {
    const args = this.operationMeta.get(operation)?.executor?.args;
    return !!args && within(expression, args);
  }

  /** Whether a node is inside the callback of an `api.query()` call. */
  private inAdhocCallback(node: Ast.Node, meta: OperationMeta): boolean {
    return meta.pages?.kind === 'adhoc' && within(node, meta.pages.page);
  }

  protected checkHoist(node: Ast.Node, meta: OperationMeta): boolean {
    const k = this.kind;
    const all = (nodes: readonly (Ast.Node | undefined)[]) => nodes.every((child) => !child || this.checkHoist(child, meta));
    switch (node.kind) {
      case k.NumericLiteral:
      case k.BigIntLiteral:
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral:
      case k.TrueKeyword:
      case k.FalseKeyword:
      case k.NullKeyword:
      // `#offset in this`: the name of a key, as a literal is.
      case k.PrivateIdentifier:
        return true;
      case k.Identifier: {
        const declaration = this.declarationOf(node);
        if (!declaration) return true; // a global
        if (declaration.getSourceFile().fileName !== this.file) {
          // An imported `let` can be changed by its module at any time.
          return declaration.kind !== k.VariableDeclaration || this.isConstName((declaration as Ast.VariableDeclaration).name);
        }
        // `api.query()` computes its variables when the call runs: for what its callback
        // reads, anything around it will do. What code reads from the result afterwards
        // follows the rules below: `page.pageInfo.hasNextPage ? ... : ...` on its own result
        // is not known when the call runs.
        if (this.inAdhocCallback(node, meta)) {
          if (!within(declaration, meta.pages!.page)) return true;
          // A const local destructured or read from a value around the call (`const { page: { limit } } = settings`):
          // evaluated in its place where the call is made (see `pageParamEdits`), as its copy is.
          const local = this.adhocLocal(declaration, meta.pages!.page);
          return !!local && !this.readsWholeCapture(local.initializer, meta) && this.checkHoist(local.initializer, meta);
        }
        // A binding that is assigned again may not hold, where the query starts, what
        // the code reads later.
        const name = (declaration as Ast.VariableDeclaration).name;
        const binding = declaration.kind === k.VariableDeclaration || declaration.kind === k.BindingElement || declaration.kind === k.Parameter;
        if (binding && name && this.writesOf(name).length && !this.writtenBeforeStart(name, meta)) return false;
        // In a page function, the page parameter is known for each page; its locals are not.
        // A definition's const locals computed from its argument are (see `argumentLocal`).
        if (meta.pages && within(declaration, meta.pages.page)) {
          if (meta.pages.param && within(declaration, meta.pages.param)) return true;
          if (meta.pages.arg && within(declaration, meta.pages.arg)) return true;
          const initializer = this.argumentLocal(declaration);
          return !!initializer && this.checkHoist(initializer, meta);
        }
        // In the second function, so is its parameter: the parameter of the page it reads,
        // with the default applied (a default of its own is not evaluated there).
        if (meta.pages?.next && within(declaration, meta.pages.next)) {
          const own = meta.pages.next.parameters[1];
          return !!meta.pages.param && !!own && within(declaration, own.name) && !this.hasDefaults(own);
        }
        if (meta.boundary && !within(declaration, meta.boundary)) return true;
        if (!meta.boundary && (declaration.kind === k.FunctionDeclaration || declaration.kind === k.ClassDeclaration)) return true;
        // A destructured binding has its value once the whole declaration around its
        // pattern has run: `const [first] = startQuery().todos()` ends after the call.
        let settled = declaration;
        while (settled.kind === k.BindingElement) settled = settled.parent.parent;
        return settled.end <= meta.callStart;
      }
      case k.ThisKeyword:
        // The instance or object the call is made in, copied at the call (see `copiedThis`).
        return this.inAdhocCallback(node, meta) && this.copiedThis(meta.pages!.page) && this.thisOwner(node) === this.thisOwner(meta.pages!.page);
      case k.PropertyAccessExpression:
        // A property of an object an `api.query()` callback also uses whole is not copied at the call.
        if (this.readsWholeCapture(node, meta)) return false;
        // A definition is computed from its argument: a property of anything else (a
        // signal's `value`, a store) can change without the definition knowing.
        // A member of a module-level `const` (`page.limit`) is evaluated when the definition runs.
        if (meta.pages?.kind === 'definition' && !this.readsArgument(node, meta.pages) && !this.moduleConstMember(node)) return false;
        return this.checkHoist((node as Ast.PropertyAccessExpression).expression, meta);
      case k.CallExpression: {
        // `count.peek()` reads the signal like `count.value`.
        // A definition is computed from its argument: a signal elsewhere is state it does not see.
        const signal = this.signalRead(node);
        if (signal && meta.pages?.kind === 'definition' && !this.readsArgument(signal, meta.pages)) return false;
        if (signal) return this.checkHoist(signal, meta);
        // A conversion of the language's on primitives (`Number(limit)`, `text.trim()`) is what its values are: computed
        // where the query starts when they are. Any other call stays where it is.
        if (this.pureCall(node)) return this.pureOperands(node as Ast.CallExpression).every((operand) => this.checkHoist(operand, meta));
        // `useContext(Ctx)` of a module-level context reads the same where the query starts, in the same render.
        return !meta.pages && this.isModuleContextRead(node as Ast.CallExpression);
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        if (this.readsWholeCapture(node, meta)) return false;
        if (meta.pages?.kind === 'definition' && !this.readsArgument(node, meta.pages) && !this.moduleConstMember(node)) return false;
        return all([access.expression, access.argumentExpression]);
      }
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
      case k.AsExpression:
      case k.SatisfiesExpression:
      case k.TypeAssertionExpression:
      case k.TypeOfExpression:
      case k.SpreadElement:
      case k.SpreadAssignment:
        return this.checkHoist((node as Ast.ParenthesizedExpression).expression, meta);
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.PlusPlusToken || unary.operator === k.MinusMinusToken) return false;
        return this.checkHoist(unary.operand, meta);
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator >= k.FirstAssignment && operator <= k.LastAssignment) return false;
        // `'wide' in flags` of an object an `api.query()` callback also uses whole: not copied at the call.
        if (operator === k.InKeyword && this.readsWholeCapture(binary.right, meta)) return false;
        return all([binary.left, binary.right]);
      }
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        return all([conditional.condition, conditional.whenTrue, conditional.whenFalse]);
      }
      case k.TemplateExpression:
        return all((node as Ast.TemplateExpression).templateSpans.map((span) => span.expression));
      case k.ArrayLiteralExpression:
        return all((node as Ast.ArrayLiteralExpression).elements);
      case k.ObjectLiteralExpression:
        return all((node as Ast.ObjectLiteralExpression).properties);
      case k.PropertyAssignment: {
        const property = node as Ast.PropertyAssignment;
        if (property.name.kind === k.ComputedPropertyName) return false;
        return this.checkHoist(property.initializer, meta);
      }
      case k.ShorthandPropertyAssignment:
        return this.checkHoist((node as Ast.ShorthandPropertyAssignment).name, meta);
    }
    return false;
  }

  /**
   * Whether every write of a binding is done when `startQuery()` runs, and none comes after
   * it in that run: each is before the call, in the function that makes it (not in a
   * function there, which may run later), and the call is not in a loop there.
   * `let args; if (more) args = { limit: 3 }; else args = { limit: 1 }; const q = startQuery();`
   */
  private writtenBeforeStart(name: Ast.Node, meta: OperationMeta): boolean {
    const k = this.kind;
    if (meta.pages || meta.executor) return false;
    const owner = (node: Ast.Node) => {
      let around: Ast.Node | undefined = node.parent;
      while (around && !this.isFunctionBoundary(around)) around = around.parent;
      return around;
    };
    const fn = owner(meta.call);
    if (!fn) return false;
    for (let node: Ast.Node | undefined = meta.call.parent; node && !same(node, fn); node = node.parent) {
      const kind = node.kind;
      if (kind === k.ForStatement || kind === k.ForOfStatement || kind === k.ForInStatement || kind === k.WhileStatement || kind === k.DoStatement) return false;
    }
    return this.writesOf(name).every((write) => {
      const at = 'node' in write ? write.node : 'at' in write ? write.at : write.source;
      return at.end <= meta.callStart && same(owner(at), fn);
    });
  }
}
