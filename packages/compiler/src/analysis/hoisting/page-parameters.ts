/**
 * Names an argument refers to: imports, locals, defaults, and the page parameter of a paged query.
 */
import type { Edit } from '../analysis-results.ts';
import type { FnNode, OperationMeta, PagesMeta } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { PAGE_PARAM } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import type { OperationIR, VariableDef } from '../../ir.ts';
import { graphqlName } from '../../project/module-names.ts';
import { same } from '../../shared/node-keys.ts';
import { PureCalls } from './pure-calls.ts';

export abstract class PageParameters extends PureCalls {
  /** Variables of mutation/subscription arguments, evaluated where they are written. */
  protected inPlace = new Map<VariableDef, Ast.Node>();
  /** The expression a variable was first computed from, where there was one (see `variableOrigin`). */
  protected variableNodes = new Map<VariableDef, Ast.Node>();
  /** `startPages()` calls whose second function's destructured page parameter a variable reads (see `pageParamText`). */
  protected nextBound = new Set<PagesMeta>();
  /** Whether a function is the callback of a `defineQuery()` call, in any module (in `DefinitionOperations`). */
  protected abstract isDefinitionCallback(fn: FnNode): boolean;
  /** The operation a call defines or runs (`defineQuery`, `startQuery`, ...), kept by call (in `OperationStarts`). */
  protected abstract operationFor(call: Ast.CallExpression): OperationIR | undefined;
  /** The `startPages()` operation a function is the page function (0) or second function (1) of (in `DefinitionOperations`). */
  protected abstract pagesOf(fn: Ast.Node): { operation: OperationIR; meta: PagesMeta; role: 0 | 1 } | undefined;
  protected abstract checkHoist(node: Ast.Node, meta: OperationMeta): boolean;

  /** `useContext(Ctx)` or `use(Ctx)` of a library, with `Ctx` a module-level context. */
  protected isModuleContextRead(call: Ast.CallExpression): boolean {
    return call.arguments.length === 1 && !!this.contextHook(call) && !!this.contextBinding(call.arguments[0]!);
  }

  /** The first name in an expression that a definition cannot compute its variables from, for the message. */
  protected foreignName(expression: Ast.Node, meta: PagesMeta): Ast.Node | undefined {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node) => {
      if (found) return;
      // A conversion of the language's (`Number(limit)`): what it converts, not the function.
      if (this.pureCall(node)) {
        for (const operand of this.pureOperands(node as Ast.CallExpression)) visit(operand);
        return;
      }
      const signal = this.signalRead(node);
      if (signal && !this.readsArgument(signal, meta)) {
        found = node;
        return;
      }
      if (node.kind === k.PropertyAccessExpression && !this.readsArgument(node, meta)) {
        found = node;
        return;
      }
      if (node.kind === k.Identifier && !(node.parent?.kind === k.PropertyAccessExpression && same((node.parent as Ast.PropertyAccessExpression).name, node))) {
        const declaration = this.declarationOf(node);
        if (declaration && !(meta.param && within(declaration, meta.param)) && !(meta.arg && within(declaration, meta.arg)) &&
          !this.checkHoist(node, this.metaOfPages(meta))) found = node;
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** The operation meta whose `pages` is this. */
  private metaOfPages(pages: PagesMeta): OperationMeta {
    for (const meta of this.operationMeta.values()) if (meta.pages === pages) return meta;
    throw new Error('tactiql: no operation for these pages');
  }

  /**
   * Whether a chain of property reads starts from a definition's argument, directly or
   * through a const local that holds such a chain (`const opts = p.opts; opts.limit`).
   */
  protected readsArgument(access: Ast.Node, meta: PagesMeta): boolean {
    const root = this.rootOf(access);
    const declaration = root.kind === this.kind.Identifier ? this.declarationOf(root) : undefined;
    if (!declaration) return false;
    if (meta.param && within(declaration, meta.param)) return true;
    if (meta.arg && within(declaration, meta.arg)) return true;
    const initializer = this.argumentLocal(declaration);
    return !!initializer && this.rootOf(initializer).kind === this.kind.Identifier && !same(this.rootOf(initializer), root) &&
      this.readsArgument(initializer, meta);
  }

  /**
   * The initializer of a const local declared in a definition's callback, `const opts = p.opts`:
   * computed from the argument and module constants (see `checkHoist`), it is known where the
   * variables are computed too, which evaluate the initializer in its place (see `pageParamEdits`).
   */
  protected argumentLocal(declaration: Ast.Node): Ast.Expression | undefined {
    const k = this.kind;
    if (declaration.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !variable.initializer || !this.isConstName(variable.name)) return undefined;
    for (let node: Ast.Node | undefined = variable.parent; node; node = node.parent) {
      if (!this.isFunctionLiteral(node)) continue;
      if (!this.isDefinitionCallback(node as FnNode)) continue;
      return variable.initializer;
    }
    return undefined;
  }

  /**
   * A const local of an `api.query()` callback that holds a property path of a value from
   * around the call: `const n = settings.limit`, `const { limit } = settings.page`, `const {
   * page: { limit } } = settings`, `const { page } = settings` (then `page.limit`). Its value
   * is that path of the initializer, which is known where the call is made: `text` is how
   * to compute it there. Patterns with defaults, rest elements, computed keys or array
   * patterns are not followed.
   */
  protected adhocLocal(declaration: Ast.Node, callback: FnNode): { initializer: Ast.Expression; text: string } | undefined {
    const k = this.kind;
    const path: string[] = [];
    let node: Ast.Node = declaration;
    while (node.kind === k.BindingElement) {
      const element = node as Ast.BindingElement;
      if (element.dotDotDotToken || element.initializer || element.parent?.kind !== k.ObjectBindingPattern) return undefined;
      const key = this.nameOfProperty(element.propertyName ?? element.name);
      if (key === undefined || (element.propertyName && element.propertyName.kind === k.ComputedPropertyName)) return undefined;
      path.unshift(key);
      node = element.parent.parent!;
    }
    if (node.kind !== k.VariableDeclaration || !within(node, callback)) return undefined;
    const variable = node as Ast.VariableDeclaration;
    if (!variable.initializer || !this.isConstName(variable.name)) return undefined;
    // Declared in the callback itself, not in a function inside it, which may run at any time.
    let owner: Ast.Node | undefined = variable.parent;
    while (owner && !this.isFunctionBoundary(owner)) owner = owner.parent;
    if (!owner || !same(owner, callback)) return undefined;
    const initializer = variable.initializer;
    const inner = this.hoistText(initializer);
    const base = /^[\w$.]+$/.test(inner) ? inner : `(${inner})`;
    const plain = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name);
    return { initializer, text: base + path.map((key) => (plain(key) ? `.${key}` : `[${JSON.stringify(key)}]`)).join('') };
  }

  /** Whether a parameter has a default value, its own or one inside its destructuring. */
  protected hasDefaults(parameter: Ast.ParameterDeclaration): boolean {
    const k = this.kind;
    if (parameter.initializer) return true;
    const visit = (node: Ast.Node): boolean => {
      if (node.kind !== k.ObjectBindingPattern && node.kind !== k.ArrayBindingPattern) return false;
      return (node as Ast.ObjectBindingPattern).elements.some((element) =>
        element.kind === k.BindingElement && (!!(element as Ast.BindingElement).initializer || visit((element as Ast.BindingElement).name!)));
    };
    return visit(parameter.name);
  }

  /**
   * What a name bound by a page parameter is called in the function computing a page's
   * variables (see `queryEdit`): it takes the parameter as `$tactiql_param`, so that
   * a value of the component with the same name is not shadowed there. The second
   * function's parameter is the same value. Undefined for any other name.
   */
  protected pageParamText(identifier: Ast.Node): string | undefined {
    const k = this.kind;
    const declaration = this.declarationOf(identifier);
    if (!declaration || (declaration.kind !== k.Parameter && declaration.kind !== k.BindingElement)) return undefined;
    let parameter: Ast.Node | undefined = declaration;
    while (parameter && parameter.kind !== k.Parameter) parameter = parameter.parent;
    const pages = parameter?.parent && this.pagesOf(parameter.parent);
    if (!pages?.meta.param) return undefined;
    const own = pages.role === 0 ? pages.meta.param : pages.meta.next?.parameters[1];
    if (!own || !same(own, parameter)) return undefined;
    if (own.name.kind === k.Identifier) return this.binding(PAGE_PARAM);
    if (pages.role === 1) this.nextBound.add(pages.meta);
    return this.binding(`${pages.role === 0 ? '$tactiql_p_' : '$tactiql_n_'}${(identifier as Ast.Identifier).text}`);
  }

  /** Edits that rename the names a page parameter binds within a range (see `pageParamText`). */
  protected pageParamEdits(root: Ast.Node): Edit[] {
    const k = this.kind;
    const edits: Edit[] = [];
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        // Property names are not references: `p.offset`, `{ offset: 1 }`, `{ offset: x } = ...`.
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
        if (parent?.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).name, node)) return;
        if (parent?.kind === k.BindingElement && (parent as Ast.BindingElement).propertyName && same((parent as Ast.BindingElement).propertyName!, node)) return;
        let renamed = this.pageParamText(node);
        if (renamed === undefined) {
          // A const local of a definition, computed from its argument: evaluated in its place.
          const declaration = parent?.kind === k.VariableDeclaration || parent?.kind === k.BindingElement && same((parent as Ast.BindingElement).name, node)
            ? undefined : this.declarationOf(node);
          const initializer = declaration && !within(declaration, root) ? this.argumentLocal(declaration) : undefined;
          // A const local of an `api.query()` callback read from a value around the call: the same, as a path of it.
          const callback = !initializer && declaration && !within(declaration, root) ? this.adhocCallbackAround(declaration) : undefined;
          const local = callback && this.adhocLocal(declaration!, callback);
          if (!initializer && !local) return;
          renamed = initializer ? `(${this.hoistText(initializer)})` : /^[\w$.]+$/.test(local!.text) ? local!.text : `(${local!.text})`;
        }
        const start = node.getStart(this.sourceFile);
        const text = (node as Ast.Identifier).text;
        // `{ offset }` keeps its key: `{ offset: $tactiql_param }`.
        const shorthand = parent && !same(node, root) && (parent.kind === k.ShorthandPropertyAssignment ||
          (parent.kind === k.BindingElement && !(parent as Ast.BindingElement).propertyName &&
            !(parent as Ast.BindingElement).dotDotDotToken && parent.parent?.kind === k.ObjectBindingPattern));
        edits.push({ start, end: node.end, text: shorthand ? `${text}: ${renamed}` : renamed });
        return;
      }
      node.forEachChild(visit);
    };
    visit(root);
    return edits;
  }

  /** Whether an expression reads `this` (outside functions in it that have their own). */
  protected thisIn(expression: Ast.Node): boolean {
    const k = this.kind;
    let found = false;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (node.kind === k.ThisKeyword) found = true;
      else if (node.kind !== k.FunctionExpression && node.kind !== k.FunctionDeclaration && node.kind !== k.ClassDeclaration && node.kind !== k.ClassExpression) node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** The `api.query()` callback a node is declared in, directly. */
  private adhocCallbackAround(node: Ast.Node): FnNode | undefined {
    let owner: Ast.Node | undefined = node.parent;
    while (owner && !this.isFunctionBoundary(owner)) owner = owner.parent;
    if (!owner || !this.isFunctionLiteral(owner)) return undefined;
    let call: Ast.Node = owner;
    while (call.parent && this.isWrapper(call.parent)) call = call.parent;
    if (call.parent?.kind !== this.kind.CallExpression) return undefined;
    const operation = this.operationFor(call.parent as Ast.CallExpression);
    const pages = operation && this.operationMeta.get(operation)?.pages;
    return pages?.kind === 'adhoc' && same(pages.page, owner) ? (owner as FnNode) : undefined;
  }

  /** Source text of an expression evaluated where a page's variables are computed. */
  protected hoistText(expression: Ast.Node): string {
    const edits = this.pageParamEdits(expression);
    if (!edits.length) return this.text(expression);
    return this.textWithEdits(expression.getStart(this.sourceFile), expression.end, edits);
  }

  /** A function literal passed to an array method (`todos.map(...)`), which runs it right away. */
  protected isArrayCallback(fn: Ast.Node): boolean {
    const parent = fn.parent;
    if (!this.isFunctionLiteral(fn) || !parent || parent.kind !== this.kind.CallExpression) return false;
    const call = parent as Ast.CallExpression;
    const member = this.calleeMember(call.expression);
    if (!member || !call.arguments.some((arg) => same(arg, fn))) return false;
    const receiver = this.checker.getNonNullableType(this.typeAt(member.receiver));
    return this.facts.isList(receiver);
  }

  protected addVariable(operation: OperationIR, hint: string, type: string, expr: string, node?: Ast.Node, fallback?: string): string {
    // A value written in a mutation's arguments runs exactly once where it is written,
    // so two equal texts (`uuid()`) are still two values.
    const inPlace = !!node && this.isInPlace(node, operation);
    const existing =
      !inPlace && operation.variables.find((variable) => variable.expr === expr && variable.type === type && variable.default === fallback);
    if (existing) return existing.name;
    const base = graphqlName(hint);
    let name = base;
    for (let suffix = 2; operation.variables.some((variable) => variable.name === name); suffix++) {
      name = `${base}_${suffix}`;
    }
    const variable: VariableDef = fallback === undefined ? { name, type, expr } : { name, type, expr, default: fallback };
    operation.variables.push(variable);
    if (node) this.variableNodes.set(variable, node);
    if (inPlace) this.inPlace.set(variable, node!);
    return name;
  }
}
