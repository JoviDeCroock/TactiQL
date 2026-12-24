/**
 * Layer 9 of the chain listed at the top of analyze.ts, the section "Hoisting" of a module's
 * analysis: the expressions that become operation variables, computed where the query starts
 * (`canHoist`, `checkHoist`, `hoistText`), the guards of a fragment's reads (`guardPart`,
 * `guardsOnPath`, `checkRootGuard`) and whether code between the query start and a read may
 * throw (`codeMayThrow`, `callMayThrow`). What it calls in the rest of the analysis is declared
 * as abstract members in `AnalysisSurface`, or here when no other section calls it.
 */
import type { Edit } from './analysis-results.ts';
import type { FnNode, HoistedGuard, OperationMeta, PagesMeta, Throwing, WriteRule } from './analysis-types.ts';
import { within } from './analyze-functions.ts';
import {
  HOOK_MODULES, HOOKS_THAT_DO_NOT_THROW, PAGE_PARAM, PURE_GLOBALS, PURE_NUMBER_FUNCTIONS, QUIET, QUIET_ITERABLES, QUIET_PRIMITIVE_METHODS,
  QUIET_WITHOUT_ARGUMENTS, THROWS,
} from './analyze-tables.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { isExternalPath, isLanguageLibPath } from './builtins.ts';
import { DEFINE_QUERY, START_QUERY } from '../schema/codegen.ts';
import { codes } from '../diagnostics/diagnostics.ts';
import type { Condition, FragmentIR, OperationIR, RootIR, VariableDef } from '../ir.ts';
import { graphqlName } from '../project/module-names.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import { WriteRuleAnalysis } from './write-rule.ts';

export abstract class Hoisting extends WriteRuleAnalysis {
  readonly operations: OperationIR[] = [];
  /** Variables of mutation/subscription arguments, evaluated where they are written. */
  protected inPlace = new Map<VariableDef, Ast.Node>();
  /** The expression a variable was first computed from, where there was one (see `variableOrigin`). */
  protected variableNodes = new Map<VariableDef, Ast.Node>();
  private hoistable = new Map<string, boolean>();
  /** `startPages()` calls whose second function's destructured page parameter a variable reads (see `pageParamText`). */
  protected nextBound = new Set<PagesMeta>();
  /** Whether a call may throw (see `callMayThrow`), by call. */
  private throwingCalls = new Map<string, boolean>();
  /** Whether a function's code may throw (see `bodyMayThrow`), by body. */
  private throwingBodies = new Map<string, boolean>();
  /** The bodies being walked, outermost first. */
  private throwingWalk: string[] = [];
  /** Bodies walked whose answer waits on the walk at this index of `throwingWalk` (a cycle), in the order they ended. */
  private throwingWaiting = new Map<string, number>();
  /** The guards each condition `conditionOf` builds tests, in the order they hold. */
  protected conjuncts = new Map<string, readonly string[]>();
  /** The variable name of a guard (`!!(shown.value)` → `shown`), by its text. */
  protected guardNames = new Map<string, string>();
  /** Where each guard is written (see `guardPart`), by its text. */
  protected guardSites = new Map<string, { start: number; end: number }[]>();
  /** The guards each `@include` variable of an operation or argument of a fragment tests, where they are written (see `guardSourcesOf`). */
  private guardVariables = new Map<RootIR, Map<string, { start: number; end: number }[]>>();
  /** The names this module declares bindings of (see `declaresName`). */
  private declaredNames: Set<string> | undefined;


  // What only this section calls in the rest of the analysis (the rest is in `AnalysisSurface`).
  /** A call's arguments; a tagged template's are its strings, then each substitution (in `ReturnSummaries`). */
  protected abstract argumentsOf(call: Ast.CallExpression | Ast.TaggedTemplateExpression): readonly Ast.Node[];
  /** Whether the `this` an `api.query()` callback reads is the one where the call is made, and that is the instance of a class or an object literal. */
  protected abstract copiedThis(callback: FnNode): boolean;
  /** Whether a function is the callback of a `defineQuery()` call, in any module (in `Operations`). */
  protected abstract isDefinitionCallback(fn: FnNode): boolean;
  /** A member of a module-level `const` of the project (`page.limit`, `SIZES['large']`), not a signal's value: the same object wherever it is read, like the const itself (in `ArgumentSites`). */
  protected abstract moduleConstMember(node: Ast.Node): boolean;
  /** The outermost node with exactly this range (in `FragmentOwners`). */
  protected abstract nodeAt(start: number, end: number): Ast.Node | undefined;
  /** The operation a call defines or runs (`defineQuery`, `startQuery`, ...), kept by call (in `Operations`). */
  protected abstract operationFor(call: Ast.CallExpression): OperationIR | undefined;
  /** The `startPages()` operation a function is the page function (0) or second function (1) of (in `Operations`). */
  protected abstract pagesOf(fn: Ast.Node): { operation: OperationIR; meta: PagesMeta; role: 0 | 1 } | undefined;
  /** Whether `node` reads a property of (or tests a key in) a name an `api.query()` callback uses whole: the object is not copied at the call, so what the property is when the read runs is not what it was then. */
  protected abstract readsWholeCapture(node: Ast.Node, meta: OperationMeta): boolean;
  /** The call a message says to compute a value before, by the kind of query: a feed's `startPages()`, `api.query()`, `startQuery()` (in `BindingWrites`). */
  protected abstract startName(pages: PagesMeta | undefined): string;
  /** The function or class member whose `this` a node sees: the nearest one around it that is not an arrow function (arrows see the `this` around them), or the module. */
  protected abstract thisOwner(node: Ast.Node): Ast.Node;
  /** Every name this module may assign to, in any part of an assignment's target (in `BindingWrites`). */
  protected abstract assignedNames(): ReadonlySet<string>;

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
  private isInPlace(expression: Ast.Node, operation: OperationIR): boolean {
    const args = this.operationMeta.get(operation)?.executor?.args;
    return !!args && within(expression, args);
  }

  /** Whether a node is inside the callback of an `api.query()` call. */
  private inAdhocCallback(node: Ast.Node, meta: OperationMeta): boolean {
    return meta.pages?.kind === 'adhoc' && within(node, meta.pages.page);
  }

  private checkHoist(node: Ast.Node, meta: OperationMeta): boolean {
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

  /** `useContext(Ctx)` or `use(Ctx)` of a library, with `Ctx` a module-level context. */
  private isModuleContextRead(call: Ast.CallExpression): boolean {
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
  private argumentLocal(declaration: Ast.Node): Ast.Expression | undefined {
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
  private adhocLocal(declaration: Ast.Node, callback: FnNode): { initializer: Ast.Expression; text: string } | undefined {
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

  /** One guard as tested where the query starts, remembering the name its variable gets. */
  protected guardPart(expression: Ast.Node, text: string, positive: boolean, nullish: boolean | undefined): string {
    const part = nullish ? `(${text}) == null` : `${positive ? '!!' : '!'}(${text})`;
    const name = nullish ? undefined : this.nameOfValue(expression);
    if (name !== undefined && !this.guardNames.has(part)) this.guardNames.set(part, `${positive ? '' : 'not_'}${name}`);
    const start = expression.getStart(this.sourceFile);
    let sites = this.guardSites.get(part);
    if (!sites) this.guardSites.set(part, (sites = []));
    if (!sites.some((site) => site.start === start)) sites.push({ start, end: expression.end });
    return part;
  }

  /**
   * Where the guards an `@include` variable of one of this module's operations, or a guard
   * argument of one of its fragments, tests are written, for `tactiql why`. None for a
   * variable that is not a guard of the operation itself (one a fragment's guard becomes, linked).
   */
  guardSourcesOf(root: string, variable: string): readonly { start: number; end: number; text: string }[] {
    const ir = this.operations.find((candidate) => candidate.name === root) ?? this.fragments.get(root);
    const sites = ir && this.guardVariables.get(ir)?.get(variable);
    return (sites ?? []).map((site) => ({ ...site, text: this.sourceText.slice(site.start, site.end) }));
  }

  /** Remembers where a guard of a fragment is written (see `guardSourcesOf`). */
  protected noteFragmentGuard(fragment: FragmentIR, key: string, node: Ast.Node): void {
    let byKey = this.fragmentGuardSites.get(fragment);
    if (!byKey) this.fragmentGuardSites.set(fragment, (byKey = new Map()));
    let sites = byKey.get(key);
    if (!sites) byKey.set(key, (sites = []));
    const start = node.getStart(this.sourceFile);
    if (!sites.some((site) => site.start === start)) sites.push({ start, end: node.end });
  }

  /** Records the guards a variable (an operation's) or argument (a fragment's) tests (see `guardSourcesOf`). */
  protected noteGuardVariable(root: RootIR, name: string, sites: readonly { start: number; end: number }[]): void {
    let byName = this.guardVariables.get(root);
    if (!byName) this.guardVariables.set(root, (byName = new Map()));
    const known = byName.get(name) ?? [];
    for (const site of sites) if (!known.some((other) => other.start === site.start)) known.push(site);
    byName.set(name, known.sort((a, b) => a.start - b.start));
  }

  /**
   * The condition under which an access runs, as far as it can be decided where the
   * query starts. Guards that depend on later values are dropped, which only ever
   * widens the condition, so the data is there whenever the access happens.
   */
  protected conditionOf(access: Ast.Node, root: RootIR): Condition {
    if (root.kind !== 'operation') return this.fragmentCondition(access, root);
    // Mutations and subscriptions start when they are called; there is no earlier
    // moment at which a guard could be decided.
    if (root.operation !== 'query') return null;
    const guards = this.guardsOnPath(access, root, false);
    // A guard that could throw where the query starts is dropped, which widens.
    const known = new Set<string>();
    const parts: string[] = [];
    const add = (expression: Ast.Node, positive: boolean, nullish: boolean | undefined): void => {
      // `a && b` holding is `a` and `b` holding (and `a || b` failing, both failing): one
      // guard each, so `if (a) if (b)` and `a && b &&` give the same condition.
      const inner = this.skipOuter(expression);
      const operator = inner.kind === this.kind.BinaryExpression ? (inner as Ast.BinaryExpression).operatorToken.kind : undefined;
      if (!nullish && operator === (positive ? this.kind.AmpersandAmpersandToken : this.kind.BarBarToken)) {
        add((inner as Ast.BinaryExpression).left, positive, nullish);
        add((inner as Ast.BinaryExpression).right, positive, nullish);
        return;
      }
      const text = this.totalText(expression, known);
      if (text === undefined) return;
      parts.push(this.guardPart(expression, text, positive, nullish));
      if (positive && !nullish) for (const ref of this.testedReferences(expression)) known.add(ref);
    };
    for (const { expression, positive, nullish } of guards?.hoisted ?? []) add(expression, positive, nullish);
    if (!parts.length) return null;
    const condition = parts.join(' && ');
    this.conjuncts.set(condition, parts);
    return new Set([condition]);
  }

  /**
   * A root field read under a guard that cannot be evaluated where the query starts is
   * fetched regardless (see `conditionOf`): the query is sent even when the guard is
   * false. Said as a warning when the guard could be computed before the query starts
   * (it uses nothing that exists only after: a call, say), with how.
   */
  protected checkRootGuard(access: Ast.Node, operation: OperationIR, field: string): void {
    if (operation.operation !== 'query' || field === '__typename') return;
    const blocked = this.guardsOnPath(access, operation, false)?.blocked;
    if (!blocked) return;
    const meta = this.operationMeta.get(operation)!;
    // A guard on query data, or on values computed after the query starts, cannot move before it;
    // one that is written after the start must not (its value at the read is what counts). What
    // can move is a call of values that exist when the query starts.
    if (!this.movableCall(blocked, meta)) return;
    const guard = this.text(blocked);
    const fix = meta.pages?.kind === 'definition'
      ? `Make it part of the definition's argument, (query, { ok }) => (ok ? ... : ...), and compute it where "${meta.pages.name ?? DEFINE_QUERY}" is run ` +
        `(startQuery(${meta.pages.name ?? DEFINE_QUERY}, { ok: ${guard} })), so the query sends nothing when no root field is read.`
      : `Assign it to a const before ${this.startName(meta.pages)} (const ok = ${guard};) and test that, so the query sends nothing when no root field is read.`;
    this.report('warning', codes.rootGuardNotDecided, blocked,
      `"${guard}" cannot be decided when the query starts, so "${field}" is fetched regardless: ${operation.name} is sent even when ` +
      `it is false. ${fix}`);
  }

  /** Whether a guard is a call of values that exist when the query starts: one that could move before it (see `checkRootGuard`). */
  private movableCall(guard: Ast.Node, meta: OperationMeta): boolean {
    let movable = true;
    let call = false;
    const visit = (node: Ast.Node) => {
      if (!movable) return;
      if (node.kind === this.kind.CallExpression || node.kind === this.kind.NewExpression) call = true;
      if (node.kind === this.kind.Identifier) {
        const declaration = this.declarationOf(node);
        if (declaration && declaration.getSourceFile().fileName === this.file && meta.boundary && within(declaration, meta.boundary) &&
          declaration.end > meta.callStart) movable = false;
      }
      if (!this.isFunctionBoundary(node)) node.forEachChild(visit);
    };
    visit(guard);
    return movable && call;
  }

  /**
   * TACTIQL1101's advice for a guard at a range of an operation's function: undefined unless it
   * is a call that could move before the query starts; else how to write it (see `checkRootGuard`).
   */
  movableGuardFix(operation: OperationIR, start: number, end: number): string | undefined {
    const meta = this.operationMeta.get(operation);
    const node = this.nodeAt(start, end);
    if (!meta || !node || !this.movableCall(node, meta)) return undefined;
    const guard = this.text(node);
    return meta.pages?.kind === 'definition'
      ? `Make it part of the definition's argument, (query, { ok }) => (ok ? ... : ...), and compute it where "${meta.pages.name ?? DEFINE_QUERY}" is run ` +
        `(startQuery(${meta.pages.name ?? DEFINE_QUERY}, { ok: ${guard} })), so it is @include.`
      : `Assign it to a const before ${this.startName(meta.pages)} (const ok = ${guard};) and test that, so it is @include: fetched only while it holds.`;
  }

  /**
   * The guards on the way from an access up to the function that starts the query,
   * outermost first: branches of `if`, `?:`, `&&`, `||` and `??`, and early exits
   * before it (`if (!user) return null;`). `hoisted` are those that can be evaluated
   * where the query starts; `blocked` is the first that cannot. `unmodeled` is the
   * outermost statement that decides whether the access runs in a way that is not a
   * guard: a loop, `try`, a `switch` case, an exit after the query starts that is not
   * an `if` of its own. A guard is only as good as the moment it runs, and code in a
   * nested function may run long after the query started, so unless
   * `throughFunctions` is set only array callbacks are seen through; undefined when
   * the walk cannot reach that function.
   */
  /**
   * Whether a node holds the call that starts the query (`meta.callStart`): a branch that does
   * was taken when the query started, so what guards it is no condition of the query.
   */
  protected heldAtStart(meta: OperationMeta): (node: Ast.Node) => boolean {
    return (node) => node.getStart(this.sourceFile) <= meta.callStart && meta.callStart < node.end;
  }

  protected guardsOnPath(
    access: Ast.Node,
    operation: OperationIR,
    throughFunctions: boolean,
  ): { hoisted: HoistedGuard[]; blocked: Ast.Node | undefined; unmodeled: Ast.Node | undefined; before: Ast.Node[] } | undefined {
    const meta = this.operationMeta.get(operation)!;
    const k = this.kind;
    const hoisted: HoistedGuard[] = [];
    let blocked: Ast.Node | undefined;
    let unmodeled: Ast.Node | undefined;
    const before: Ast.Node[] = [];
    const guard = (expression: Ast.Node, positive: boolean, nullish?: true) => {
      // `if (!user) return` guards on `user`.
      expression = this.skipOuter(expression);
      while (!nullish && expression.kind === k.PrefixUnaryExpression && (expression as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
        positive = !positive;
        expression = this.skipOuter((expression as Ast.PrefixUnaryExpression).operand);
      }
      // `open && todo.done && <Details />` holding is each part holding: the parts the query can compute
      // are kept (`@include(if: $open)`), the others dropped, which only widens. Not when what it cannot
      // compute only tests that an object is there (`props && todo && ...`): that guard is kept whole, as before.
      if (!nullish && !this.canHoist(expression, operation, 'guard')) {
        const parts = this.partsOf(expression, positive);
        const lost = parts.filter((part) => !this.canHoist(this.skipOuter(part), operation, 'guard'));
        if (parts.length > 1 && lost.some((part) => !this.existenceTest(part))) {
          for (const part of parts.reverse()) {
            if (this.canHoist(this.skipOuter(part), operation, 'guard')) guard(part, positive);
            else blocked = expression; // (said as written: "ready && p.opts")
          }
          return;
        }
      }
      if (this.canHoist(expression, operation, 'guard')) hoisted.push(nullish ? { expression, positive, nullish } : { expression, positive });
      else blocked = expression; // the outermost one, since the walk goes outwards
    };

    let child = access;
    let node = access.parent;
    // A guard whose branch holds the call that starts the query held when it started: the query is no
    // more conditional on it than on anything else before it. Written into the call as a variable, its
    // expression would run a second time (a getter may answer otherwise: QA13 #16).
    const held = this.heldAtStart(meta);
    for (; node && !same(node, meta.boundary) && !same(node, meta.pages?.page) && !same(node, meta.pages?.next); child = node, node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node) && !throughFunctions) return undefined;
      if (held(child)) continue;
      if (node.kind === k.IfStatement) {
        const statement = node as Ast.IfStatement;
        if (same(child, statement.thenStatement)) guard(statement.expression, true);
        else if (same(child, statement.elseStatement)) guard(statement.expression, false);
      } else if (node.kind === k.ConditionalExpression) {
        const conditional = node as Ast.ConditionalExpression;
        if (same(child, conditional.whenTrue)) guard(conditional.condition, true);
        else if (same(child, conditional.whenFalse)) guard(conditional.condition, false);
      } else if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        if (same(child, binary.right)) {
          if (binary.operatorToken.kind === k.AmpersandAmpersandToken) guard(binary.left, true);
          else if (binary.operatorToken.kind === k.BarBarToken) guard(binary.left, false);
          else if (binary.operatorToken.kind === k.QuestionQuestionToken) guard(binary.left, true, true);
        }
      } else if (node.kind === k.Block || node.kind === k.SourceFile) {
        // Statements before this one that leave early: `if (!user) return null;`. The
        // closest is pushed first, so that after reversing they read in source order.
        const exits: Ast.IfStatement[] = [];
        for (const statement of (node as Ast.Block).statements) {
          if (same(statement, child)) break;
          const conditional = statement as Ast.IfStatement;
          // One that left before the call that starts the query, in this block: it did not leave, the query started.
          if (statement.end <= meta.callStart && held(node)) continue;
          if (statement.kind === k.IfStatement && !conditional.elseStatement && this.exits(conditional.thenStatement)) exits.push(conditional);
          // Exits that ran before the query started did not stop it from starting.
          else if (statement.end > meta.callStart && this.mayLeave(statement)) unmodeled = statement;
          if (statement.end > meta.callStart) before.push(statement);
        }
        for (const exit of exits.reverse()) guard(exit.expression, false);
      } else if (this.isConditionalStatement(node, child)) {
        unmodeled = node;
      }
    }
    // Reads outside the function that starts the query cannot be tied to its guards.
    if (meta.boundary && !node) return undefined;
    return { hoisted: hoisted.reverse(), blocked, unmodeled, before };
  }

  /** The parts of `a && b && c` holding (positive), or of `a || b` failing: each must. */
  private partsOf(expression: Ast.Node, positive: boolean): Ast.Node[] {
    const inner = this.skipOuter(expression);
    if (inner.kind === this.kind.BinaryExpression && (inner as Ast.BinaryExpression).operatorToken.kind === (positive ? this.kind.AmpersandAmpersandToken : this.kind.BarBarToken)) {
      return [...this.partsOf((inner as Ast.BinaryExpression).left, positive), ...this.partsOf((inner as Ast.BinaryExpression).right, positive)];
    }
    return [expression];
  }

  /** A test that an object is there (`todo`, `p.user`, `!viewer`): a value typed as an object, or null or undefined. */
  private existenceTest(node: Ast.Node): boolean {
    const k = this.kind;
    let test = this.skipOuter(node);
    while (test.kind === k.PrefixUnaryExpression && (test as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) test = this.skipOuter((test as Ast.PrefixUnaryExpression).operand);
    if (test.kind !== k.Identifier && test.kind !== k.PropertyAccessExpression && test.kind !== k.ElementAccessExpression) return false;
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(test);
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const present = members.filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
    return present.length > 0 && present.every((member) => !!(member.flags & (TypeFlags.Object | TypeFlags.NonPrimitive | TypeFlags.Intersection)));
  }

  /**
   * The first of the statements run between the query start and a read (see `guardsOnPath`) that may throw (see
   * `codeMayThrow`): a call, a getter or setter that may, a read of what `!` says is there (`ids.at(0)!.length`,
   * `ids[0].length`: a list may be empty), or code of a kind not known not to (QA12 #2: `${value}` of an object, a
   * pattern of `value!`, a spread or `for...of` of an iterable, `in`). A value that can throw must not run before it:
   * where the code throws, the source never gets to the value, and evaluated first the value would throw its own error
   * in place of the one the code throws (a RangeError for `1n / n` where `JSON.parse` throws a SyntaxError: what catches
   * the one may not catch the other).
   */
  protected throwingCallIn(statements: readonly Ast.Node[]): Ast.Node | undefined {
    this.prefetchMembers(statements);
    return statements.find((statement) => this.codeMayThrow([statement], 'before').throws);
  }

  /** A property read runs a getter, an assignment a setter: asked of the checker at once, for `codeMayThrow`. */
  private prefetchMembers(roots: readonly Ast.Node[]): void {
    const k = this.kind;
    const members: Ast.Node[] = [];
    const collect = (node: Ast.Node) => {
      if (this.isFunctionBoundary(node)) return;
      if (node.kind === k.PropertyAccessExpression) members.push((node as Ast.PropertyAccessExpression).name);
      node.forEachChild(collect);
    };
    for (const root of roots) collect(root);
    this.prefetchSymbols(members);
  }

  /**
   * For `throwingCallIn`: a read or call of what may not be there although its type says it is: what `!` asserts
   * (`ids.at(0)!.length`, of a value whose type admits null or undefined) or an element of a list (`ids[i].length`).
   */
  private readOfMissing(node: Ast.Node): boolean {
    const k = this.kind;
    if (node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression && node.kind !== k.CallExpression) return false;
    if ((node as Ast.PropertyAccessExpression).questionDotToken) return false;
    let object = (node as Ast.PropertyAccessExpression).expression;
    while (object.kind === k.ParenthesizedExpression) object = (object as Ast.ParenthesizedExpression).expression;
    if (object.kind === k.NonNullExpression) return this.mayBeNullish((object as Ast.NonNullExpression).expression);
    if (object.kind !== k.ElementAccessExpression) return false;
    const index = this.skipOuter((object as Ast.ElementAccessExpression).argumentExpression);
    // `p['label']` names a member; a number reads an element, which a list may not have.
    if (index.kind === k.StringLiteral || index.kind === k.NoSubstitutionTemplateLiteral) return false;
    return !(object as Ast.ElementAccessExpression).questionDotToken;
  }

  /**
   * Whether a property read or assignment runs a getter or setter of the project that may throw, like a call: dotted
   * (`box.count`), or by a key (`box['count']`, `box[key]` of a constant key; any accessor the type has where the key is
   * not known). One rule with an object's spread and pattern (`propertiesMayThrow`), QA13 #1.
   */
  private accessorMayThrow(access: Ast.PropertyAccessExpression | Ast.ElementAccessExpression): Throwing {
    const k = this.kind;
    let parent: Ast.Node = access;
    while (parent.parent && this.isWrapper(parent.parent)) parent = parent.parent;
    const assigned = !!parent.parent && this.isAssignment(parent.parent) && same(parent.parent.left, parent);
    const read = !assigned || (parent.parent as Ast.BinaryExpression).operatorToken.kind !== k.EqualsToken;
    if (access.kind === k.ElementAccessExpression) {
      const element = access as Ast.ElementAccessExpression;
      const key = this.constantKey(element.argumentExpression);
      return this.propertiesMayThrow(element.expression, key === undefined ? 'all' : [key], read, assigned);
    }
    return this.accessorSymbolMayThrow(this.symbolAt((access as Ast.PropertyAccessExpression).name), read, assigned, false);
  }

  /** A key known before the code runs: a literal (`x['count']`, `x[0]`), or what a constant's type says (`x[key]`). */
  private constantKey(node: Ast.Node): string | undefined {
    const literal = this.literalKey(node);
    if (literal !== undefined) return literal;
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(this.skipOuter(node));
    if (type.flags & TypeFlags.StringLiteral) return (type as Sync.StringLiteralType).value;
    if (type.flags & TypeFlags.NumberLiteral) return String((type as Sync.NumberLiteralType).value);
    return undefined;
  }

  /**
   * Whether reading properties of a value runs a getter of the project that may throw (or assigning, a setter): those
   * named, `all` its accessors (a key not known), or `own`, those an object's spread or rest pattern copies (`{ ...box }`,
   * `const { ...rest } = box`), which are the object's own: an object literal's, not a class's, which are its
   * prototype's. Each member of a union. A type that declares no accessor runs none (a proxy, or an accessor added with
   * `Object.defineProperty`, is outside the model: see SOUNDNESS.md).
   */
  private propertiesMayThrow(object: Ast.Node, names: readonly string[] | 'all' | 'own', read: boolean, assigned: boolean): Throwing {
    const { TypeFlags, SymbolFlags } = this.host.backend.sync;
    const type = this.checker.getNonNullableType(this.typeAt(object));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    let low = Infinity;
    for (const member of members) {
      // A primitive's and a list's (the library's) members are not accessors.
      if (!(member.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.isList(member)) continue;
      const symbols = typeof names === 'string'
        ? this.checker.getPropertiesOfType(member).filter((symbol) => !!(symbol.flags & SymbolFlags.Accessor))
        : names.flatMap((name) => this.facts.propertySymbol(member, name) ?? []);
      for (const symbol of symbols) {
        const found = this.accessorSymbolMayThrow(symbol, read, assigned, names === 'own');
        if (found.throws) return THROWS;
        low = Math.min(low, found.low);
      }
    }
    return low === Infinity ? QUIET : { throws: false, low };
  }

  /** For `accessorMayThrow`, `propertiesMayThrow`: the getter (read) or setter (assigned) a property's symbol declares. */
  private accessorSymbolMayThrow(symbol: Sync.Symbol | undefined, read: boolean, assigned: boolean, own: boolean): Throwing {
    const k = this.kind;
    if (!symbol || !(symbol.flags & this.host.backend.sync.SymbolFlags.Accessor)) return QUIET;
    let low = Infinity;
    for (const handle of symbol.declarations) {
      if (!(handle.kind === k.GetAccessor ? read : handle.kind === k.SetAccessor && assigned)) continue;
      // Copied by a spread: a class's accessors are its prototype's, which a spread does not read.
      // A library's, or one declared without code (`declare class`): it may run anything.
      if (isExternalPath(handle.path)) return THROWS;
      const accessor = handle.resolve() as Ast.AccessorDeclaration | undefined;
      if (own && (accessor?.parent?.kind === k.ClassDeclaration || accessor?.parent?.kind === k.ClassExpression)) continue;
      if (!accessor?.body) return THROWS;
      const body = this.bodyMayThrow(accessor.body);
      if (body.throws) return THROWS;
      low = Math.min(low, body.low);
    }
    return { throws: false, low };
  }

  /**
   * Whether a function's code may throw (see `codeMayThrow`), its parameters' defaults included. Each body is walked once
   * (`throwingBodies`), however many ways lead to it and however deep. A body still being walked (a cycle: `request` ->
   * `receive` -> `request`) is taken not to throw where it is reached again, as what it throws is found where its walk
   * began; what was found with that assumption waits (`throwingWaiting`) until the walk that began the cycle ends, and
   * gets its answer: the functions of a cycle each reach all the others, so they throw alike.
   */
  private bodyMayThrow(body: Ast.Node): Throwing {
    const key = keyOf(body);
    const known = this.throwingBodies.get(key);
    if (known !== undefined) return known ? THROWS : QUIET;
    const waiting = this.throwingWaiting.get(key);
    if (waiting !== undefined) return { throws: false, low: waiting };
    const walking = this.throwingWalk.indexOf(key);
    if (walking >= 0) return { throws: false, low: walking };
    const index = this.throwingWalk.push(key) - 1;
    const mark = [...this.throwingWaiting.keys()].length;
    // Its parameters' patterns run as its code does, when it is called (QA12 #3); their defaults where a call leaves the
    // argument undefined, as that call is walked (`defaultsMayThrow`, QA13 #5).
    const fn = body.parent;
    const roots = fn && (this.isFunctionBoundary(fn)) ? [...(fn as Ast.SignatureDeclaration).parameters, body] : [body];
    let found: Throwing;
    try {
      this.prefetchMembers(roots);
      found = this.codeMayThrow(roots, 'body');
    } finally {
      this.throwingWalk.pop();
    }
    const { throws, low } = found;
    const since = [...this.throwingWaiting.keys()].slice(mark);
    // The walk that began a cycle, or one that throws: what waited in it has its answer. (What it walked that waits on
    // a walk below it is in one cycle with it: it reaches what is below, which reaches it.)
    if (throws || low >= index) {
      this.throwingBodies.set(key, throws);
      for (const other of since) {
        this.throwingBodies.set(other, throws);
        this.throwingWaiting.delete(other);
      }
      return throws ? THROWS : QUIET;
    }
    // Waits on a walk below it, as does what waited on this one.
    for (const other of since) this.throwingWaiting.set(other, Math.min(this.throwingWaiting.get(other)!, low));
    this.throwingWaiting.set(key, low);
    return { throws: false, low };
  }

  /**
   * Whether code may throw, by one model of how it runs, shared by a value hoisted to where the query starts
   * (`throwsOtherwise`), the code run before it (`throwingCallIn`) and the functions that code calls (`bodyMayThrow`).
   * A closed list: the kinds of code that cannot throw by themselves are listed below, with what they cannot throw on
   * (an operand's type); any other kind may (`delete`, `await`, `yield`, `instanceof`, a class, a decorator, `using`,
   * `with`). Converting a value to a primitive (`${value}`, `a + b`, `a < b`, `a == b`, a computed key) may throw on an
   * object (its `toString` or `valueOf` runs), a symbol or what may be anything; spreading, `for...of` and an array
   * pattern on what is not a list, string, `Set` or `Map` (its iterator runs); an object pattern on what may be null or
   * undefined. A property read runs the project's getter it names (`accessorMayThrow`) and nothing else (a proxy is
   * assumed not to be handed where a type is declared). `mode`: `before`, the statements run before the value, where
   * a `throw` or an `if` that exits is a guard (see `guardsOnPath`); `body`, a function's code, its parameters'
   * defaults and patterns included; `value`, the hoisted value, where a call is a signal's read and a property of
   * null is `mayThrow`'s. Calls are followed in `before` and `body` (`callMayThrow`), as is a read of what `!` says is
   * there (`readOfMissing`); getters and setters in all three, a hoisted value's too (QA13 #16), but a signal's `value`.
   */
  private codeMayThrow(roots: readonly Ast.Node[], mode: 'before' | 'body' | 'value'): Throwing {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const calls = mode !== 'value';
    const loose = TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.IndexedAccess | TypeFlags.Conditional;
    const symbol = TypeFlags.ESSymbol | TypeFlags.UniqueESSymbol;
    const bigint = TypeFlags.BigInt | TypeFlags.BigIntLiteral;
    // What is checked once the walk is done, by the operand's type, in one round trip to the checker.
    type Check = { node: Ast.Node; flags: number; objects?: boolean; list?: boolean; present?: boolean; declared?: boolean };
    const checks: Check[] = [];
    // `in` needs an object on its right: what `typeof x === 'object'` (and `x &&`) to its left proved.
    const objects = new Map<string, number>();
    const truthy = new Map<string, number>();
    const ins: { node: Ast.Node; object: boolean; truthy: boolean }[] = [];
    let throws = false;
    let low = Infinity;
    const follow = (found: Throwing) => {
      if (found.throws) throws = true;
      else low = Math.min(low, found.low);
    };
    // Converted to a primitive: an object runs its `valueOf` or `toString`.
    const coerce = (node: Ast.Node, flags = symbol) => checks.push({ node, flags, objects: true, declared: mode === 'value' });
    // An object pattern of what `!` says is there, or of an element a list may not have (as `readOfMissing`).
    const asserted = (source: Ast.Node | undefined) => {
      if (!source || !calls) return false;
      let node = source;
      while (node.kind === k.ParenthesizedExpression) node = (node as Ast.ParenthesizedExpression).expression;
      if (node.kind === k.NonNullExpression) return this.mayBeNullish((node as Ast.NonNullExpression).expression);
      if (node.kind !== k.ElementAccessExpression || (node as Ast.ElementAccessExpression).questionDotToken) return false;
      const index = this.skipOuter((node as Ast.ElementAccessExpression).argumentExpression);
      return index.kind !== k.StringLiteral && index.kind !== k.NoSubstitutionTemplateLiteral;
    };
    // An object pattern reads the properties it names, and a rest element the object's own (QA13 #2).
    // (A name not known, `{ [key]: value }`, may be any of its accessors.)
    const named = (names: readonly (string | undefined)[], rest: boolean, source: Ast.Node) => {
      if (!calls) return;
      if (rest) follow(this.propertiesMayThrow(source, 'own', true, false));
      if (names.length) follow(this.propertiesMayThrow(source, names.includes(undefined) ? 'all' : names as string[], true, false));
    };
    const pattern = (name: Ast.Node, source: Ast.Node | undefined) => {
      if (name.kind === k.ObjectBindingPattern) {
        if (asserted(source)) throws = true;
        else checks.push({ node: name, flags: 0, present: true });
        const elements = (name as Ast.ObjectBindingPattern).elements;
        named(elements.filter((element) => !element.dotDotDotToken).map((element) => this.nameOfProperty(element.propertyName ?? element.name)),
          elements.some((element) => !!element.dotDotDotToken), name);
      } else if (name.kind === k.ArrayBindingPattern) checks.push({ node: name, flags: 0, list: true });
    };
    const visit = (node: Ast.Node): void => {
      if (throws || this.isFunctionBoundary(node)) return;
      // Identifiers, literals, keywords, punctuation; types, which do not run.
      if (node.kind <= k.LastToken || (node.kind >= k.FirstTypeNode && node.kind <= k.LastTypeNode)) return;
      switch (node.kind) {
        case k.TypeParameter:
        case k.InterfaceDeclaration:
        case k.TypeAliasDeclaration:
        case k.HeritageClause:
          return;
        case k.CallExpression:
        case k.NewExpression:
        case k.TaggedTemplateExpression:
          if (calls) follow(this.callMayThrow(node as Ast.CallExpression));
          // A hoisted value's calls are signal reads, which do not throw, and the language's conversions (`pureCall`).
          else if (this.pureCall(node) === 'throws') throws = true;
          if (calls && this.readOfMissing(node)) throws = true;
          break;
        case k.PropertyAccessExpression:
          // A hoisted value runs the getters it reads where the query starts, maybe where its code would not
          // run them (a signal's `value` is the signal's state, as in `checkHoist`).
          if (calls || !this.signalRead(node)) follow(this.accessorMayThrow(node as Ast.PropertyAccessExpression));
          if (calls && this.readOfMissing(node)) throws = true;
          break;
        case k.ElementAccessExpression: {
          if (calls) follow(this.accessorMayThrow(node as Ast.ElementAccessExpression));
          if (calls && this.readOfMissing(node)) throws = true;
          const index = (node as Ast.ElementAccessExpression).argumentExpression;
          // A key is converted to a string (a symbol is a key as it is).
          checks.push({ node: index, flags: 0, objects: true, declared: mode === 'value' });
          break;
        }
        case k.ComputedPropertyName:
          checks.push({ node: (node as Ast.ComputedPropertyName).expression, flags: 0, objects: true, declared: mode === 'value' });
          break;
        case k.ThrowStatement:
          // Before the value: what an exit runs leaves anyway, and the value is guarded by its condition.
          if (mode === 'before') return;
          throws = true;
          return;
        case k.IfStatement: {
          const conditional = node as Ast.IfStatement;
          if (mode === 'before' && !conditional.elseStatement && this.exits(conditional.thenStatement)) return visit(conditional.expression);
          break;
        }
        case k.SpreadElement:
          checks.push({ node: (node as Ast.SpreadElement).expression, flags: 0, list: true, declared: mode === 'value' });
          break;
        case k.SpreadAssignment:
        case k.JsxSpreadAttribute:
          // `{ ...box }` reads each of the object's own properties.
          if (calls) follow(this.propertiesMayThrow((node as Ast.SpreadAssignment).expression, 'own', true, false));
          break;
        case k.ForOfStatement:
          if ((node as Ast.ForOfStatement).awaitModifier) throws = true;
          else checks.push({ node: (node as Ast.ForOfStatement).expression, flags: 0, list: true });
          break;
        case k.VariableDeclarationList:
          // `using`: what it disposes of runs at the end of the block.
          if (node.flags & this.host.backend.ast.NodeFlags.Using) throws = true;
          break;
        case k.VariableDeclaration:
          pattern((node as Ast.VariableDeclaration).name, (node as Ast.VariableDeclaration).initializer);
          break;
        case k.Parameter:
          pattern((node as Ast.ParameterDeclaration).name, undefined);
          // Its default runs only where a call leaves the argument undefined: walked for that call (`defaultsMayThrow`).
          if (mode === 'body') return visit((node as Ast.ParameterDeclaration).name);
          break;
        case k.BindingElement:
          pattern((node as Ast.ParameterDeclaration).name, undefined);
          break;
        case k.CatchClause: {
          const variable = (node as Ast.CatchClause).variableDeclaration;
          // What is thrown may be anything.
          if (variable && variable.name.kind !== k.Identifier) throws = true;
          break;
        }
        case k.PrefixUnaryExpression:
        case k.PostfixUnaryExpression: {
          const unary = node as Ast.PrefixUnaryExpression;
          // `!x` only tests; `+x` converts a bigint too.
          if (unary.operator === k.PlusToken) coerce(unary.operand, symbol | bigint);
          else if (unary.operator !== k.ExclamationToken) coerce(unary.operand);
          break;
        }
        case k.TemplateExpression:
          // A tag is handed the values as they are.
          if (node.parent?.kind !== k.TaggedTemplateExpression) {
            for (const span of (node as Ast.TemplateExpression).templateSpans) coerce(span.expression);
          }
          break;
        case k.BinaryExpression: {
          const binary = node as Ast.BinaryExpression;
          const operator = binary.operatorToken.kind;
          switch (operator) {
            case k.AmpersandAmpersandToken: {
              visit(binary.left);
              const proved = [...this.typeofObjectReferences(binary.left)];
              const present = [...this.testedReferences(binary.left)];
              for (const ref of proved) objects.set(ref, (objects.get(ref) ?? 0) + 1);
              for (const ref of present) truthy.set(ref, (truthy.get(ref) ?? 0) + 1);
              visit(binary.right);
              for (const ref of proved) objects.set(ref, objects.get(ref)! - 1);
              for (const ref of present) truthy.set(ref, truthy.get(ref)! - 1);
              return;
            }
            case k.BarBarToken:
            case k.QuestionQuestionToken:
            case k.CommaToken:
            case k.EqualsEqualsEqualsToken:
            case k.ExclamationEqualsEqualsToken:
            case k.AmpersandAmpersandEqualsToken:
            case k.BarBarEqualsToken:
            case k.QuestionQuestionEqualsToken:
              break;
            case k.EqualsToken: {
              // `[a, b] = value`, `({ a } = value)`: a pattern.
              const target = this.skipOuter(binary.left);
              if (target.kind === k.ArrayLiteralExpression) checks.push({ node: binary.right, flags: 0, list: true });
              else if (target.kind === k.ObjectLiteralExpression) {
                if (asserted(binary.right)) throws = true;
                else checks.push({ node: binary.right, flags: 0, present: true });
                const properties = (target as Ast.ObjectLiteralExpression).properties;
                named(properties.filter((property) => property.kind !== k.SpreadAssignment).map((property) => this.nameOfProperty(property.name)),
                  properties.some((property) => property.kind === k.SpreadAssignment), binary.right);
              }
              break;
            }
            case k.InKeyword: {
              const right = this.skipOuter(binary.right);
              const ref = right.kind === k.Identifier || right.kind === k.PropertyAccessExpression ? this.referenceText(right) : undefined;
              ins.push({ node: right, object: !!ref && !!objects.get(ref), truthy: !!ref && !!truthy.get(ref) });
              break;
            }
            case k.EqualsEqualsToken:
            case k.ExclamationEqualsToken: {
              // `x == null` converts nothing: `undefined` the global, not a binding of that name (QA13 #3).
              const nullish = (side: Ast.Node) => {
                const bare = this.skipOuter(side);
                return bare.kind === k.NullKeyword || this.isGlobalObject(bare, 'undefined');
              };
              if (!nullish(binary.left) && !nullish(binary.right)) {
                checks.push({ node: binary.left, flags: 0, objects: true, declared: mode === 'value' });
                checks.push({ node: binary.right, flags: 0, objects: true, declared: mode === 'value' });
              }
              break;
            }
            case k.SlashToken:
            case k.PercentToken:
            case k.AsteriskAsteriskToken:
            case k.SlashEqualsToken:
            case k.PercentEqualsToken:
            case k.AsteriskAsteriskEqualsToken: {
              // A bigint literal divisor (`n / 2n`) is not zero, and one as exponent not negative.
              const literal = this.skipOuter(binary.right).kind === k.BigIntLiteral;
              coerce(binary.left, literal && !/^0+n$/.test(this.text(binary.right).replace(/[\s()_]/g, '')) ? symbol : bigint | symbol);
              if (!literal) coerce(binary.right, bigint | symbol);
              break;
            }
            default:
              if (operator === k.InstanceOfKeyword || !(operator >= k.FirstBinaryOperator && operator <= k.LastBinaryOperator)) {
                throws = true;
                return;
              }
              // Arithmetic, shifts, bitwise operators, comparisons and their assignments.
              coerce(binary.left);
              coerce(binary.right);
          }
          break;
        }
        case k.ArrayLiteralExpression:
        case k.ObjectLiteralExpression:
        case k.PropertyAssignment:
        case k.ShorthandPropertyAssignment:
        case k.ParenthesizedExpression:
        case k.AsExpression:
        case k.SatisfiesExpression:
        case k.TypeAssertionExpression:
        case k.NonNullExpression:
        case k.ExpressionWithTypeArguments:
        case k.TypeOfExpression:
        case k.VoidExpression:
        case k.ConditionalExpression:
        case k.TemplateSpan:
        case k.OmittedExpression:
        case k.MetaProperty:
        case k.ObjectBindingPattern:
        case k.ArrayBindingPattern:
        case k.Block:
        case k.EmptyStatement:
        case k.VariableStatement:
        case k.ExpressionStatement:
        case k.DoStatement:
        case k.WhileStatement:
        case k.ForStatement:
        case k.ForInStatement:
        case k.ContinueStatement:
        case k.BreakStatement:
        case k.ReturnStatement:
        case k.SwitchStatement:
        case k.CaseBlock:
        case k.CaseClause:
        case k.DefaultClause:
        case k.LabeledStatement:
        case k.TryStatement:
        case k.DebuggerStatement:
        case k.EnumDeclaration:
        case k.EnumMember:
        case k.JsxElement:
        case k.JsxSelfClosingElement:
        case k.JsxOpeningElement:
        case k.JsxClosingElement:
        case k.JsxFragment:
        case k.JsxOpeningFragment:
        case k.JsxClosingFragment:
        case k.JsxAttribute:
        case k.JsxAttributes:
        case k.JsxExpression:
        case k.JsxNamespacedName:
        case k.NotEmittedStatement:
        case k.PartiallyEmittedExpression:
          break;
        default:
          throws = true;
          return;
      }
      if (!throws) node.forEachChild(visit);
    };
    for (const root of roots) visit(root);
    if (throws) return THROWS;
    if (checks.length || ins.length) {
      this.prefetchTypes([...checks.filter(({ declared }) => !declared).map(({ node }) => node), ...ins.map(({ node }) => node)]);
      const membersOf = (types: readonly Sync.Type[]) =>
        types.flatMap((type) => (type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]))
          // A type parameter is what it is constrained to.
          .map((type) => (type.flags & TypeFlags.TypeParameter ? this.checker.getBaseConstraintOfType(type) ?? type : type));
      const primitive = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BigIntLike | TypeFlags.BooleanLike | TypeFlags.EnumLike | symbol | TypeFlags.Index;
      const object = (member: Sync.Type) =>
        member.flags & TypeFlags.Intersection
          ? !(member as Sync.UnionOrIntersectionType).getTypes().some((part) => !!(part.flags & primitive))
          : !!(member.flags & (TypeFlags.Object | TypeFlags.NonPrimitive));
      const nullish = TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void;
      const iterable = (member: Sync.Type) =>
        !!(member.flags & TypeFlags.StringLike) || this.facts.isList(member) || this.quietIterable(member);
      if (ins.some(({ node, object: proved, truthy: present }) => {
        const types = this.declaredTypes(node);
        if (!types) return true;
        return membersOf(types).some((member) => {
          if (member.flags & (TypeFlags.Object | TypeFlags.NonPrimitive | TypeFlags.Intersection)) return false;
          // `typeof x === 'object'` holds for null too: that takes `x` being truthy.
          if (member.flags & (TypeFlags.Null | loose | TypeFlags.Undefined | TypeFlags.Void)) return !(proved && present);
          return !proved;
        });
      })) return THROWS;
      const thrown = checks.some(({ node, flags, objects: converts, list, present, declared }) => {
        const types = declared ? this.declaredTypes(node) : [this.typeAt(node)];
        if (!types) return true;
        return membersOf(types).some((member) => {
          if (member.flags & loose) return true;
          if (list) return !iterable(member);
          if (present) return !!(member.flags & nullish);
          return !!(member.flags & flags) || (!!converts && object(member));
        });
      });
      if (thrown) return THROWS;
    }
    return low === Infinity ? QUIET : { throws: false, low };
  }

  /** For `codeMayThrow`: a library's iterable whose iterator does not throw (`Set`, `Map`, what their methods return). */
  private quietIterable(type: Sync.Type): boolean {
    const symbol = type.getSymbol();
    return !!symbol && QUIET_ITERABLES.has(symbol.name) && this.libraryType(symbol);
  }


  /**
   * For `callMayThrow`: the functions, with their code, a call whose callee is a value may run (see `valueCallees`; a
   * name bound to a value: a parameter, a `let`, a binding of a pattern, a `const` of an expression), `unknown` where
   * the compiler cannot follow the value to each. Undefined where the callee names its function.
   */
  private valueCandidates(call: Ast.CallExpression): readonly FnNode[] | 'unknown' | undefined {
    const k = this.kind;
    const bodies = (fns: readonly FnNode[]) => fns.map((fn) => this.implementationOf(fn) ?? fn);
    const valued = this.valueCallees(call);
    if (valued) return valued.unknown ? 'unknown' : bodies(valued.fns);
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(callee);
    if (!declaration || this.isFnNode(declaration) || declaration.kind === k.ImportSpecifier || declaration.kind === k.ImportClause) return undefined;
    if (!this.mayBeProjectFunction(callee)) return undefined;
    const found = this.functionsCalled(callee);
    return found.unknown || found.params.length ? 'unknown' : bodies(found.fns);
  }

  /**
   * Whether a call may throw: an assertion function (`asserts x`); a function of the project that throws, directly or
   * through what it calls (each function a value may be, see `valueCandidates`); a function declared without code (a
   * library's, `declare function`, a method of an interface, a function type), except the few of the language that
   * cannot (see `quietLibraryCall`); a callee whose signature the checker does not know (typed any). The generated
   * schema module's functions are taken as declared.
   */
  private callMayThrow(call: Ast.CallExpression): Throwing {
    const k = this.kind;
    const key = keyOf(call);
    const known = this.throwingCalls.get(key);
    if (known !== undefined) return known ? THROWS : QUIET;
    const signature = this.signatureOf(call);
    const handle = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    const declaration = handle?.resolve() as Ast.SignatureDeclaration | undefined;
    let out: Throwing = QUIET;
    // `asserts x`, `asserts x is T`: it throws where `x` does not hold.
    const predicate = declaration?.type;
    if (predicate?.kind === k.TypePredicate && (predicate as Ast.TypePredicateNode).assertsModifier) out = THROWS;
    else if (!declaration || !handle) out = this.skipOuter(call.expression).kind !== k.SuperKeyword ? THROWS : QUIET;
    else if (handle.path === this.host.generatedPath) out = QUIET;
    else if (call.kind === k.CallExpression && this.libraryHook(call)) out = this.hookMayThrow(call, this.libraryHook(call)!);
    else if (isExternalPath(handle.path)) out = this.quietLibraryCall(call, declaration) ? QUIET : THROWS;
    else {
      // A value that may be any of several functions (`run(n)` of `run = flag ? quiet : check`, a parameter, a `let`
      // written elsewhere): each of them, not the one the checker names; one the compiler cannot follow may throw.
      const values = call.kind === k.CallExpression ? this.valueCandidates(call) : undefined;
      // Declared without code (`declare function`, `declare class`, a method of an interface, a function type): anything.
      const fn = this.isFnNode(declaration) ? this.implementationOf(declaration) : declaration.kind === k.Constructor ? declaration as Ast.SignatureDeclaration : undefined;
      const fns = values === 'unknown' ? undefined : values ?? [fn];
      if (!fns || fns.some((each) => !(each as FnNode | undefined)?.body)) out = THROWS;
      else {
        let low = Infinity;
        for (const each of fns as readonly Ast.SignatureDeclaration[]) {
          for (const found of [this.bodyMayThrow((each as FnNode).body!), this.defaultsMayThrow(call, each)]) {
            if (found.throws) {
              low = Infinity;
              out = THROWS;
              break;
            }
            low = Math.min(low, found.low);
          }
          if (out.throws) break;
        }
        if (!out.throws) out = low === Infinity ? QUIET : { throws: false, low };
      }
    }
    // (Not kept while it waits on a walk that has not ended.)
    if (out.low === Infinity) this.throwingCalls.set(key, out.throws);
    return out;
  }


  /**
   * For `callMayThrow`: which of React's or Preact's own hooks that do not suspend a call is (`HOOKS_THAT_DO_NOT_THROW`),
   * imported from the library (`import { useMemo } from 'react'`, `React.useMemo` of `import * as React`), not by its name
   * alone: a project's hook of that name is followed as any function is. `use()` is not one. By this file's import.
   */
  protected libraryHook(call: Ast.CallExpression): string | undefined {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    let local: Ast.Node;
    let name: string;
    if (callee.kind === k.Identifier) [local, name] = [callee, (callee as Ast.Identifier).text];
    else if (callee.kind === k.PropertyAccessExpression && (callee as Ast.PropertyAccessExpression).expression.kind === k.Identifier) {
      [local, name] = [(callee as Ast.PropertyAccessExpression).expression, (callee as Ast.PropertyAccessExpression).name.text];
    } else return undefined;
    const symbol = this.symbolAt(local);
    if (!symbol || !(symbol.flags & this.host.backend.sync.SymbolFlags.Alias)) return undefined;
    const handle = symbol.declarations[0];
    if (!handle || handle.path !== this.sourceFile.path) return undefined;
    let node: Ast.Node | undefined = handle.resolve();
    if (node?.kind === k.ImportSpecifier) {
      if (local !== callee) return undefined;
      const specifier = node as Ast.ImportSpecifier;
      name = (specifier.propertyName ?? specifier.name).text;
    } else if (node?.kind === k.NamespaceImport || node?.kind === k.ImportClause) {
      if (local === callee) return undefined;
    } else return undefined;
    while (node && node.kind !== k.ImportDeclaration) node = node.parent;
    const from = node && this.skipOuter((node as Ast.ImportDeclaration).moduleSpecifier);
    if (!from || from.kind !== k.StringLiteral || !HOOK_MODULES.has((from as Ast.StringLiteral).text)) return undefined;
    return HOOKS_THAT_DO_NOT_THROW.has(name) ? name : undefined;
  }

  /**
   * For `callMayThrow`: a library hook that does not suspend throws only outside a render, where the program is broken
   * either way (SOUNDNESS.md). What it runs during the call is walked as a call: `useMemo`'s function, `useState`'s
   * initializer (a function it is given), `useReducer`'s `init`, `useSyncExternalStore`'s snapshots. Its arguments are
   * walked where they are written.
   */
  private hookMayThrow(call: Ast.CallExpression, hook: string): Throwing {
    const runs = hook === 'useMemo' || hook === 'useState' ? [0] : hook === 'useReducer' ? [2] : hook === 'useSyncExternalStore' ? [1, 2] : [];
    let low = Infinity;
    for (const index of runs) {
      const argument = call.arguments[index] && this.skipOuter(call.arguments[index]);
      if (!argument) continue;
      // `useState(1)`: a value, not run. One whose type may be a function is.
      if (hook === 'useState' && !this.isFunctionLiteral(argument) && !this.facts.callSignaturesOf(this.typeAt(argument)).length) continue;
      const fns = this.isFunctionLiteral(argument) ? { fns: [argument as FnNode], unknown: false, params: [] } : this.functionsCalled(argument);
      if (fns.unknown || fns.params.length) return THROWS;
      for (const fn of fns.fns) {
        const body = (this.implementationOf(fn) ?? fn).body;
        if (!body) return THROWS;
        const found = this.bodyMayThrow(body);
        if (found.throws) return THROWS;
        low = Math.min(low, found.low);
      }
      if (!fns.fns.length) return THROWS;
    }
    return low === Infinity ? QUIET : { throws: false, low };
  }

  /**
   * For `callMayThrow`: the defaults of a function's parameters that this call runs, those whose argument it leaves out
   * or may pass undefined by its type (`first(2, seed)` with `seed: string` runs none; a spread before it may leave any
   * out). A tag's arguments are its strings, then each substitution. (QA13 #5)
   */
  private defaultsMayThrow(call: Ast.CallExpression | Ast.NewExpression | Ast.TaggedTemplateExpression, fn: Ast.SignatureDeclaration): Throwing {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const defaults = fn.parameters.flatMap((parameter, index) => (parameter.initializer ? [{ initializer: parameter.initializer, index }] : []));
    if (!defaults.length) return QUIET;
    const args: readonly Ast.Node[] = call.kind === k.TaggedTemplateExpression ? this.argumentsOf(call as Ast.TaggedTemplateExpression)
      : (call as Ast.CallExpression).arguments ?? [];
    const spread = args.findIndex((argument) => argument.kind === k.SpreadElement);
    const undefinedFlags = TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter |
      TypeFlags.IndexedAccess | TypeFlags.Conditional;
    const run = defaults.filter(({ index }) => {
      if (spread >= 0 && spread <= index) return true;
      const argument = args[index];
      if (!argument || argument.kind === k.OmittedExpression) return true;
      // A string of a tag's is there.
      if (call.kind === k.TaggedTemplateExpression && index === 0) return false;
      const type = this.typeAt(argument);
      const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
      return members.some((member) => !!(member.flags & undefinedFlags));
    });
    if (!run.length) return QUIET;
    const roots = run.map(({ initializer }) => initializer);
    this.prefetchMembers(roots);
    return this.codeMayThrow(roots, 'body');
  }

  /**
   * For `callMayThrow`: a function of the language that cannot throw on what it is given: `Math`'s of numbers,
   * `Number.isInteger` and the other tests of `Number`, `Array.isArray`, `Object.is`. Any other library function may
   * (`JSON.parse`, `structuredClone`, `new URL`, a getter, a function typed `never`): it is not read.
   */
  private quietLibraryCall(call: Ast.CallExpression, declaration: Ast.SignatureDeclaration): boolean {
    const k = this.kind;
    if (call.kind !== k.CallExpression) return false;
    const owner = declaration.parent;
    const member = declaration.kind === k.MethodSignature ? (declaration as Ast.MethodSignatureDeclaration).name : undefined;
    if (!owner || owner.kind !== k.InterfaceDeclaration || member?.kind !== k.Identifier) return false;
    const interfaceName = (owner as Ast.InterfaceDeclaration).name.text;
    const name = (member as Ast.Identifier).text;
    if (!/(^|\/)lib\.[\w.]*\.d\.ts$/.test(declaration.getSourceFile().fileName)) return false;
    if (interfaceName === 'Math') {
      // Of a bigint or a symbol, a TypeError.
      const { TypeFlags } = this.host.backend.sync;
      const args = call.arguments.map((argument) => this.skipOuter(argument));
      if (args.some((argument) => argument.kind === k.SpreadElement)) return false;
      this.prefetchTypes(args);
      return args.every((argument) => !!(this.typeAt(argument).flags & TypeFlags.NumberLike));
    }
    if (interfaceName === 'NumberConstructor') return ['isFinite', 'isInteger', 'isNaN', 'isSafeInteger'].includes(name);
    if (interfaceName === 'ArrayConstructor') return name === 'isArray';
    if (interfaceName === 'ObjectConstructor') return name === 'is';
    return false;
  }

  /**
   * A call of the language's own whose value is that of the primitives it is given, so that in an argument it is computed
   * where the query starts, as it would be one line earlier (`const n = Number(limit)`): a global function of
   * `PURE_GLOBALS` (`Number`, `String`, `parseInt`, `encodeURIComponent`, ...), `Number.parseInt` and the other functions
   * of `PURE_NUMBER_FUNCTIONS`, `Math`'s but `random`, or a method the language declares for a value whose declared type
   * is a primitive (`text.trim()`, `n.toFixed(2)`). By the declared types, before narrowing, as where the query starts:
   * each argument a string, number, boolean or null or undefined (a bigint converts to a number with a TypeError; an
   * object runs its `valueOf` or `toString`, which is the program's code: `Number(box)` is not one), the receiver
   * a primitive too. The name is the global's: no binding of this module has it (`isGlobalObject`, and none declared in
   * the module, where the value may be computed), and the module assigns nothing to it or through it (`Math.max = f`,
   * `globalThis.Number = f`, `String.prototype.trim = f`; another module's is outside the model, as a patched prototype
   * is: SOUNDNESS.md). A method only the language declares (not one a `declare global` adds). `quiet` when it cannot
   * throw on those values, `throws` when it may (`n.toFixed(digits)`, `BigInt(text)`), which the throw rule decides as for
   * any value that may (`throwsOtherwise`). Undefined for any other call.
   */
  protected pureCall(node: Ast.Node): 'quiet' | 'throws' | undefined {
    const k = this.kind;
    if (node.kind !== k.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    if (call.arguments.some((argument) => argument.kind === k.SpreadElement)) return undefined;
    const callee = this.skipOuter(call.expression);
    const assigned = this.assignedNames();
    let quiet: boolean;
    if (callee.kind === k.Identifier) {
      const name = (callee as Ast.Identifier).text;
      const kind = PURE_GLOBALS.get(name);
      if (!kind || !this.isGlobalObject(callee, name) || this.declaresName(name) || assigned.has(name)) return undefined;
      quiet = kind === 'quiet';
    } else if (callee.kind === k.PropertyAccessExpression) {
      const access = callee as Ast.PropertyAccessExpression;
      if (access.name.kind !== k.Identifier) return undefined;
      const name = access.name.text;
      const receiver = this.skipOuter(access.expression);
      const owner = receiver.kind === k.Identifier ? (receiver as Ast.Identifier).text : undefined;
      if ((owner === 'Math' || owner === 'Number') && this.isGlobalObject(receiver, owner)) {
        if (owner === 'Math' ? name === 'random' : !PURE_NUMBER_FUNCTIONS.has(name)) return undefined;
        if (this.declaresName(owner) || assigned.has(owner)) return undefined;
        quiet = true;
      } else {
        if (!this.primitiveOperand(receiver, false) || (assigned.has(name) && assigned.has('prototype'))) return undefined;
        quiet = QUIET_PRIMITIVE_METHODS.has(name) || (QUIET_WITHOUT_ARGUMENTS.has(name) && !call.arguments.length);
      }
      // What the language declares, all of it: a member a `declare global` adds (or overloads) has code out of sight.
      const symbol = this.symbolAt(access.name);
      if (!symbol || !symbol.declarations.length || !symbol.declarations.every((handle) => isLanguageLibPath(handle.path))) return undefined;
    } else return undefined;
    for (const argument of call.arguments) {
      const operand = this.primitiveOperand(argument, true);
      if (!operand) return undefined;
      if (operand === 'bigint') quiet = false;
    }
    return quiet ? 'quiet' : 'throws';
  }

  /**
   * Why a call that looks like one `pureCall` accepts is not, for TACTIQL1004: an object handed to a conversion, `Math.random`,
   * a name of the module's own, a module that assigns to it, a receiver that may be an object. Undefined for other calls.
   */
  protected whyNotPure(node: Ast.Node): string | undefined {
    const k = this.kind;
    if (node.kind !== k.CallExpression || this.pureCall(node)) return undefined;
    const call = node as Ast.CallExpression;
    const callee = this.skipOuter(call.expression);
    const assigned = this.assignedNames();
    const objectArgument = () => {
      const argument = call.arguments.find((each) => each.kind === k.SpreadElement || !this.primitiveOperand(each, true));
      if (!argument) return undefined;
      return argument.kind === k.SpreadElement ? `its arguments are spread from "${this.text((argument as Ast.SpreadElement).expression)}"`
        : `"${this.text(argument)}" is not a string, number or boolean by its declared type, and converting anything else may run code of its own (an object's valueOf() or toString())`;
    };
    if (callee.kind === k.Identifier) {
      const name = (callee as Ast.Identifier).text;
      if (!PURE_GLOBALS.has(name)) return undefined;
      if (!this.isGlobalObject(callee, name) || this.declaresName(name)) return `"${name}" is a name this module declares, not the language's ${name}()`;
      if (assigned.has(name)) return `this module assigns to "${name}", so it may not be the language's ${name}()`;
      return objectArgument();
    }
    if (callee.kind !== k.PropertyAccessExpression) return undefined;
    const access = callee as Ast.PropertyAccessExpression;
    const name = this.text(access.name);
    const receiver = this.skipOuter(access.expression);
    const owner = receiver.kind === k.Identifier ? (receiver as Ast.Identifier).text : undefined;
    if ((owner === 'Math' || owner === 'Number') && this.isGlobalObject(receiver, owner)) {
      if (owner === 'Math' && name === 'random') return 'Math.random() gives another value each time it is called';
      if (owner === 'Number' && !PURE_NUMBER_FUNCTIONS.has(name)) return undefined;
      if (this.declaresName(owner) || assigned.has(owner)) return `this module declares or assigns to "${owner}"`;
      return objectArgument();
    }
    if (!QUIET_PRIMITIVE_METHODS.has(name) && !QUIET_WITHOUT_ARGUMENTS.has(name)) return undefined;
    if (!this.primitiveOperand(receiver, false)) {
      const type = this.declaredType(receiver);
      return `"${this.text(receiver)}" may be an object by its declared type${type ? ` (${this.checker.typeToString(type)})` : ''}, whose ${name}() is code of its own`;
    }
    return objectArgument();
  }

  /**
   * For `pureCall`: whether a value is a primitive by every type it may be declared with (see `declaredTypes`): a string,
   * number, boolean or enum (a branded one, `string & { brand }`, too), null or undefined; `bigint` for an argument that
   * may be a bigint (allowed, but it may throw), and for a receiver a bigint is as the others. Not a symbol, an object, or
   * what says nothing (`any`, `unknown`, a type parameter without a primitive constraint).
   */
  private primitiveOperand(node: Ast.Node, argument: boolean): boolean | 'bigint' {
    const { TypeFlags } = this.host.backend.sync;
    const types = this.declaredTypes(node);
    if (!types) return false;
    // Not `void`: a `() => void` result may be any value at run time, an object whose `toString` is code of its own.
    const plain = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.EnumLike | TypeFlags.Null |
      TypeFlags.Undefined;
    const bigint = TypeFlags.BigIntLike;
    let out: boolean | 'bigint' = true;
    const members = types
      .flatMap((type) => (type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]))
      .map((type) => (type.flags & TypeFlags.TypeParameter ? this.checker.getBaseConstraintOfType(type) : type));
    for (const member of members) {
      if (!member) return false;
      // A union under a constraint: each of its members.
      const parts = member.flags & TypeFlags.Union ? (member as Sync.UnionOrIntersectionType).getTypes() : [member];
      for (const part of parts) {
        const flags = part.flags & TypeFlags.Intersection
          ? (part as Sync.UnionOrIntersectionType).getTypes().reduce((all, each) => all | (each.flags & (plain | bigint)), 0)
          : part.flags;
        if (flags & plain && !(flags & bigint)) continue;
        if (flags & bigint && !(flags & plain)) {
          if (argument) out = 'bigint';
          continue;
        }
        return false;
      }
    }
    return out;
  }

  /** The values a call `pureCall` accepts is computed from: its arguments, and a method's receiver. */
  protected pureOperands(call: Ast.CallExpression): Ast.Node[] {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    const operands: Ast.Node[] = [...call.arguments];
    if (callee.kind === k.PropertyAccessExpression) {
      const receiver = (callee as Ast.PropertyAccessExpression).expression;
      const owner = this.skipOuter(receiver);
      const global = owner.kind === k.Identifier && ((owner as Ast.Identifier).text === 'Math' || (owner as Ast.Identifier).text === 'Number') &&
        this.isGlobalObject(owner, (owner as Ast.Identifier).text);
      if (!global) operands.unshift(receiver);
    }
    return operands;
  }

  /** Whether this module declares a binding of a name, anywhere: a value computed where the query starts is not read where it is written. */
  private declaresName(name: string): boolean {
    if (!this.declaredNames) {
      const k = this.kind;
      const names = new Set<string>();
      const visit = (node: Ast.Node) => {
        switch (node.kind) {
          case k.VariableDeclaration:
          case k.Parameter:
          case k.BindingElement:
          case k.FunctionDeclaration:
          case k.FunctionExpression:
          case k.ClassDeclaration:
          case k.ClassExpression:
          case k.EnumDeclaration:
          case k.ModuleDeclaration:
          case k.ImportEqualsDeclaration:
          case k.ImportSpecifier:
          case k.ImportClause:
          case k.NamespaceImport: {
            const declared = (node as Ast.VariableDeclaration).name;
            if (declared?.kind === k.Identifier) names.add((declared as Ast.Identifier).text);
          }
        }
        node.forEachChild(visit);
      };
      this.sourceFile.forEachChild(visit);
      this.declaredNames = names;
    }
    return this.declaredNames.has(name);
  }

  /**
   * Whether `child` of `node` runs only under a condition that is not a guard: the
   * body of a loop, a `switch` case, a `try` block (what throws there is caught) or
   * `catch` clause, a labeled statement (it can be left with `break`).
   */
  protected isConditionalStatement(node: Ast.Node, child: Ast.Node): boolean {
    const k = this.kind;
    switch (node.kind) {
      case k.ForStatement:
        return !same((node as Ast.ForStatement).initializer, child);
      case k.ForOfStatement:
      case k.ForInStatement:
        return same((node as Ast.ForOfStatement).statement, child);
      case k.WhileStatement:
      case k.DoStatement:
      case k.CaseClause:
      case k.DefaultClause:
      case k.CatchClause:
      case k.LabeledStatement:
        return true;
      case k.TryStatement:
        return same((node as Ast.TryStatement).tryBlock, child);
    }
    return false;
  }

  /**
   * Whether a statement may leave the code after it unrun: it returns, throws, or
   * breaks out of or continues a loop around it.
   */
  protected mayLeave(statement: Ast.Node): boolean {
    const k = this.kind;
    let found = false;
    const visit = (node: Ast.Node, loops: number, switches: number) => {
      if (found || this.isFunctionBoundary(node)) return;
      switch (node.kind) {
        case k.ReturnStatement:
        case k.ThrowStatement:
          found = true;
          return;
        case k.BreakStatement:
        case k.ContinueStatement: {
          // One without a label leaves the innermost loop (or, for `break`, switch) in the statement.
          const jump = node as Ast.BreakStatement;
          const inside = node.kind === k.BreakStatement ? loops + switches : loops;
          if (jump.label || !inside) found = true;
          return;
        }
      }
      const loop = node.kind === k.ForStatement || node.kind === k.ForOfStatement || node.kind === k.ForInStatement ||
        node.kind === k.WhileStatement || node.kind === k.DoStatement;
      node.forEachChild((inner) => visit(inner, loops + (loop ? 1 : 0), switches + (node.kind === k.SwitchStatement ? 1 : 0)));
    };
    visit(statement, 0, 0);
    return found;
  }

  /** Whether a statement always returns or throws. */
  protected exits(statement: Ast.Node): boolean {
    const k = this.kind;
    if (statement.kind === k.ReturnStatement || statement.kind === k.ThrowStatement) return true;
    if (statement.kind !== k.Block) return false;
    const last = (statement as Ast.Block).statements.at(-1);
    return !!last && this.exits(last);
  }

  /**
   * Whether evaluating an expression early can throw: it reads a property of
   * something whose declared type admits null or undefined (`p.opts.limit`), which the
   * code where it is written may only do because a guard ruled that out.
   */
  private mayThrow(expression: Ast.Node): boolean {
    const k = this.kind;
    let found = false;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (
        (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) &&
        !(node as Ast.PropertyAccessExpression).questionDotToken &&
        this.mayBeNullish((node as Ast.PropertyAccessExpression).expression)
      ) {
        found = true;
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /**
   * Whether evaluating an expression can throw other than by reading a property of null or undefined (see
   * `codeMayThrow`, by the same list as the code around it): `in` or `instanceof` on the wrong operand, a bigint divided
   * by zero (or raised to a negative power), a symbol or an object converted to a string or a number, a spread of what
   * is not a list. Operands are taken at the types they are declared with, before any narrowing, and one whose type says
   * nothing (`any`, a type parameter without a constraint) may be anything.
   */
  protected throwsOtherwise(expression: Ast.Node): boolean {
    return this.codeMayThrow([expression], 'value').throws;
  }

  /** References `typeof x === 'object'` (or `'function'`) proves are objects or null, through `&&`. */
  private typeofObjectReferences(expression: Ast.Node): Set<string> {
    const k = this.kind;
    const out = new Set<string>();
    const visit = (node: Ast.Node) => {
      node = this.skipOuter(node);
      if (node.kind !== k.BinaryExpression) return;
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if (operator === k.AmpersandAmpersandToken) {
        visit(binary.left);
        visit(binary.right);
        return;
      }
      if (operator !== k.EqualsEqualsEqualsToken && operator !== k.EqualsEqualsToken) return;
      for (const [left, right] of [[binary.left, binary.right], [binary.right, binary.left]] as const) {
        const test = this.skipOuter(left);
        const kind = this.skipOuter(right);
        if (test.kind !== k.TypeOfExpression || (kind.kind !== k.StringLiteral && kind.kind !== k.NoSubstitutionTemplateLiteral)) continue;
        if ((kind as Ast.StringLiteral).text !== 'object' && (kind as Ast.StringLiteral).text !== 'function') continue;
        const operand = this.skipOuter((test as Ast.TypeOfExpression).expression);
        if (operand.kind === k.Identifier || operand.kind === k.PropertyAccessExpression) out.add(this.referenceText(operand));
      }
    };
    visit(expression);
    return out;
  }

  /**
   * The types an expression may evaluate to as the code declares them, before any
   * narrowing: a reference's declared type, a literal key's property, an index
   * signature's values, either branch of a conditional or operand of `||`, `??`, `&&`.
   * Undefined when the declarations say nothing (it may be anything).
   */
  private declaredTypes(expression: Ast.Node): Sync.Type[] | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.Identifier:
      case k.PropertyAccessExpression: {
        const type = this.declaredType(node);
        return type && [type];
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        const base = this.declaredTypes(access.expression);
        if (!base) return undefined;
        const key = this.literalKey(access.argumentExpression);
        const { IndexKind } = this.host.backend.sync;
        const out: Sync.Type[] = [];
        for (const type of base) {
          const object = this.checker.getNonNullableType(type);
          const member = key !== undefined ? this.facts.propertyType(object, key) : undefined;
          const found = member ?? this.checker.getIndexTypeOfType(object, IndexKind.Number) ?? this.checker.getIndexTypeOfType(object, IndexKind.String);
          if (!found) return undefined;
          out.push(found);
        }
        return out;
      }
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        const whenTrue = this.declaredTypes(conditional.whenTrue);
        const whenFalse = whenTrue && this.declaredTypes(conditional.whenFalse);
        return whenTrue && whenFalse && [...whenTrue, ...whenFalse];
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator === k.CommaToken) return this.declaredTypes(binary.right);
        if (operator === k.BarBarToken || operator === k.QuestionQuestionToken || operator === k.AmpersandAmpersandToken) {
          const left = this.declaredTypes(binary.left);
          const right = left && this.declaredTypes(binary.right);
          return left && right && [...left, ...right];
        }
        break;
      }
    }
    return [this.typeAt(node)];
  }

  /**
   * Source text that evaluates an expression where the operation starts. One that may
   * throw there is wrapped in the guards it is written under: `p.opts ? q.todos({
   * limit: p.opts.limit }) : []` hoists `p.opts ? p.opts.limit : undefined`. Undefined
   * when such a guard cannot be evaluated there (reported when `report` is set).
   * `guarded` is set when the value may be undefined there although the code reading
   * the field can rely on it (the guard narrowed it).
   */
  protected hoistedText(expression: Ast.Node, operation: OperationIR, report: boolean): { text: string; guarded: boolean } | undefined {
    const text = this.text(expression);
    if (this.isInPlace(expression, operation)) return { text, guarded: false };
    const otherwise = this.throwsOtherwise(expression);
    if (!otherwise && !this.mayThrow(expression)) return { text: this.hoistText(expression), guarded: this.mayBeNullish(this.skipOuter(expression)) };
    const pages = this.operationMeta.get(operation)?.pages;
    const runs = pages?.kind === 'pages' ? 'a page is requested' : pages?.kind === 'adhoc' ? 'api.query() is called'
      : pages?.kind === 'definition' ? `the definition "${pages.name ?? DEFINE_QUERY}" runs` : `${START_QUERY}() runs`;
    const where = operation.operation === 'query' ? `query starts (${runs})` : `${operation.operation} is sent`;
    // What narrows the value in the source (an early exit, a `switch`, a type guard) has
    // not run yet where it is computed: optional chaining keeps it from throwing there.
    // Anything else that throws has to be kept from running by the guards themselves.
    const safe = this.totalText(expression, new Set(), true);
    const guards = safe === undefined ? undefined : this.guardsOnPath(expression, operation, true);
    const thrower = otherwise && guards && !guards.unmodeled ? this.throwingCallIn(guards.before) : undefined;
    if (safe === undefined || (otherwise && (!guards || guards.unmodeled || thrower))) {
      if (report) {
        const unmodeled = guards?.unmodeled ?? thrower;
        this.report('error', codes.guardNotHoistable, expression,
          `"${text}" can throw when it is evaluated before the code around it has run, where the ${where}` +
          (unmodeled ? `, and whether it runs depends on "${this.text(unmodeled).split('\n')[0]!.replace(/\s*\{$/, '')}", which the query cannot evaluate there. ` : '. ') +
          'Compute the value with property reads only, guard the read with values known when the query starts (if, ?:, &&, ||, ??), or pass the value in from a parent.', { recipe: 'guard-known-values' });
      }
      return undefined;
    }
    if (!guards) return { text: safe, guarded: true };
    const blocked = guards.blocked ?? guards.hoisted.find(({ expression: guard }) => this.guardText(guard) === undefined)?.expression;
    if (blocked) {
      if (report) {
        // Its reads made safe (`route.params!.id` as `route.params?.id`), kept in a const before that point, then guard the read
        // as well: the guard that is not known there stays as it is, around the read and not around the value.
        const inner = this.skipOuter(expression);
        const name = inner.kind === this.kind.PropertyAccessExpression ? this.text((inner as Ast.PropertyAccessExpression).name) : 'value';
        // (Without the assertions the made-safe text keeps: `route.params!?.id`.)
        const unthrowing = safe.replace(/!(?=\?\.)/g, '');
        const instead = unthrowing !== text
          ? `Read it so that it cannot throw, in a const declared before that point (const ${name} = ${unthrowing};), and guard the read with ` +
            `that const as well (${name} !== undefined && ...), or pass the value in from a parent.`
          : 'Guard it with values declared before that point, or pass the value in from a parent.';
        this.report('error', codes.guardNotHoistable, expression,
          `"${text}" is only safe to evaluate when "${this.text(blocked)}" holds, but that is not known when the ` +
          `${where}, where the value is needed. ${instead}`, { recipe: 'guard-known-values' });
      }
      return undefined;
    }
    if (!guards.hoisted.length) return { text: safe, guarded: !otherwise || safe !== this.hoistText(expression) || this.mayBeNullish(this.skipOuter(expression)) };
    // References the guards test before the value is computed are not nullish there.
    const known = new Set<string>();
    for (const { expression: guard, positive, nullish } of guards.hoisted) {
      if (positive && !nullish) for (const ref of this.testedReferences(guard)) known.add(ref);
    }
    const value = this.totalText(expression, known, true) ?? safe;
    const condition = guards.hoisted
      .map(({ expression: guard, positive, nullish }) => {
        const inner = this.guardText(guard)!;
        const simple = /^[\w$.?]+$/.test(inner);
        if (nullish) return `${simple ? inner : `(${inner})`} == null`;
        return positive ? (simple ? inner : `(${inner})`) : `!${simple ? inner : `(${inner})`}`;
      })
      .join(' && ');
    return { text: `${condition} ? ${/^[\w$.?]+$/.test(value) ? value : `(${value})`} : undefined`, guarded: true };
  }
}
