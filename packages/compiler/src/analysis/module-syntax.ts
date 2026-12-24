/**
 * Layer 12 of the chain listed at the top of analyze.ts, the section "Syntax helpers" of a
 * module's analysis: more of the module's syntax alone: the property a name spells, the names
 * of accesses, functions, elements and classes, a parameter's default. What it calls further up
 * the chain is declared as abstract members in the layers below, or here when no other layer
 * calls it.
 */
import type { Passed } from './analysis-results.ts';
import type { FnNode } from './analysis-types.ts';
import type { Ast } from '../checker/backend.ts';
import { same } from '../shared/node-keys.ts';
import { Selections } from './selections.ts';

export abstract class ModuleSyntax extends Selections {
  /** The name of the hook or function a callee names; undefined for one that only has a render hook's name (in `ReturnSummaries`). */
  protected abstract hookName(callee: Ast.Node): string | undefined;

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** The attributes of a JSX element written as `name={expression}`, by name (in `FragmentSpreads`). */
  protected abstract jsxAttributes(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): Map<string, Ast.Node>;
  /** The field names a computed key can stand for: a literal, or an expression typed as a string literal or a union of them (each is selected). Any other key on schema data is an error, since the compiler cannot tell which field is read (in `Resolution`). */
  protected abstract keysOf(expression: Ast.Node, at: Ast.Node, report?: boolean): string[] | undefined;
  /** The names a binding pattern binds, in order: `{ a, b: { c = 1 }, ...rest }` binds a, c and rest. */
  protected abstract namesBound(name: Ast.Node): Ast.Identifier[];
  /** The values returned expressions may be: both branches of a conditional, both sides of `??` and `||`, the right of `&&` (in `Callbacks`). */
  protected abstract returnedLeaves(returned: readonly Ast.Node[]): Ast.Node[];
  /** A call of a state hook whose code is out of sight (`useState`, `useReducer`), or of a store (`useStore(selector)`): what it keeps. A hook of the project is followed instead. / /** The name of a store's hook called (`useStore` of `const useStore = create(...)`), else undefined (in `Resolution`). */
  protected abstract storeHookName(callee: Ast.Node): string | undefined;

  // ---------------------------------------------------------------------------
  // Syntax helpers
  // ---------------------------------------------------------------------------

  protected nameOfProperty(name: Ast.Node | undefined): string | undefined {
    if (!name) return undefined;
    const k = this.kind;
    if (name.kind === k.Identifier || name.kind === k.StringLiteral || name.kind === k.NoSubstitutionTemplateLiteral) {
      return (name as Ast.Identifier).text;
    }
    // `{ 1: x }` and `{ 0x1: x }` both name the property "1".
    if (name.kind === k.NumericLiteral) return String(Number((name as Ast.NumericLiteral).text));
    // `{ ['cb']: x }` is `{ cb: x }`, and so is `{ [key]: x }` with `const key = 'cb'`:
    // a key the checker types as one literal.
    if (name.kind === k.ComputedPropertyName) {
      const expression = this.skipOuter((name as Ast.ComputedPropertyName).expression);
      if (expression.kind === k.StringLiteral || expression.kind === k.NoSubstitutionTemplateLiteral || expression.kind === k.NumericLiteral) {
        return this.nameOfProperty(expression);
      }
      if (expression.kind === k.Identifier || expression.kind === k.PropertyAccessExpression) {
        const names = this.computedNames(expression);
        if (names?.length === 1) return names[0];
      }
    }
    return undefined;
  }

  /** The names an access can read: its name, or each name its key's type allows. */
  protected accessNames(access: Ast.Node): string[] {
    if (access.kind === this.kind.PropertyAccessExpression) return [(access as Ast.PropertyAccessExpression).name.text];
    return this.keysOf((access as Ast.ElementAccessExpression).argumentExpression, access, false) ?? [];
  }

  /** Name a function goes by: its own, or that of the variable/property it is assigned to. */
  protected functionName(fn: FnNode): string | undefined {
    const k = this.kind;
    if (fn.kind === k.MethodDeclaration) {
      const own = this.nameOfProperty(fn.name) ?? this.memberSpelling(fn.name);
      const owner = fn.parent as Ast.ClassDeclaration;
      const className = owner && (owner.kind === k.ClassDeclaration || owner.kind === k.ClassExpression) ? this.className(owner) : undefined;
      return own && className ? `${className}_${own}` : own;
    }
    if (fn.kind !== k.ArrowFunction && fn.name) return fn.name.text;
    if (fn.kind === k.FunctionDeclaration) return this.moduleName;
    let node: Ast.Node = fn;
    // `const setTodos = useStore((state) => state.setTodos)`: the variable holds what the store
    // returns, not the selector handed to it, which goes by the store and the variable
    // (`useStore_setTodos`): never the name of the store's own `setTodos`.
    let hook: string | undefined;
    for (let parent = node.parent; parent; node = parent, parent = node.parent) {
      switch (parent.kind) {
        case k.ParenthesizedExpression:
        case k.AsExpression:
        case k.SatisfiesExpression:
          continue;
        case k.CallExpression:
          if (!hook && !same((parent as Ast.CallExpression).expression, node)) hook = this.storeHookName((parent as Ast.CallExpression).expression);
          continue;
        case k.VariableDeclaration: {
          const name = this.nameOfProperty((parent as Ast.VariableDeclaration).name);
          return hook && name ? `${hook}_${name}` : name;
        }
        case k.PropertyAssignment:
          return this.nameOfProperty((parent as Ast.PropertyAssignment).name);
        case k.BinaryExpression:
          // `cells.done = (todo) => ...`: the property it is put in, as when it is written in the object.
          return this.assignedProperty(parent as Ast.BinaryExpression, node);
        case k.PropertyDeclaration: {
          // `render = (todo: Todo) => ...` in a class: named after its class, as a method is.
          const own = this.nameOfProperty((parent as Ast.PropertyDeclaration).name) ?? this.memberSpelling((parent as Ast.PropertyDeclaration).name);
          const className = parent.parent && (parent.parent.kind === k.ClassDeclaration || parent.parent.kind === k.ClassExpression)
            ? this.className(parent.parent as Ast.ClassLikeDeclaration) : undefined;
          return own && className ? `${className}_${own}` : own;
        }
        case k.ExportAssignment:
          return this.moduleName;
        case k.JsxExpression: {
          // `<Show value={(todo) => todo.text}>`: the value of a context, which its readers call (see `contextFunctions`).
          const attribute = parent.parent;
          const element = attribute?.kind === k.JsxAttribute ? attribute.parent?.parent : undefined;
          const named = element && this.text((attribute as Ast.JsxAttribute).name) === 'value' ? this.providerNamed(element) : undefined;
          if (!named) return undefined;
          // Named after the component providing it, and the how-manieth value of that context written there.
          let owner: Ast.Node | undefined = element!.parent;
          while (owner && !this.isFunctionBoundary(owner)) owner = owner.parent;
          const ownerName = owner && this.isFnNode(owner) ? this.functionName(owner) : undefined;
          let ordinal = 0;
          const count = (node: Ast.Node): void => {
            if (node.pos >= element!.pos) return;
            const other = this.providerNamed(node);
            if (other && this.text(other) === this.text(named) && this.isFunctionLiteral(this.skipOuter(this.jsxAttributes(node as Ast.JsxOpeningElement).get('value') ?? node))) ordinal++;
            node.forEachChild(count);
          };
          if (owner) owner.forEachChild(count);
          return `${ownerName ? `${ownerName}_` : ''}${this.text(named)}_value${ordinal ? `_${ordinal + 1}` : ''}`;
        }
        case k.ReturnStatement: {
          // `get onSelect() { return (todo) => ... }`: the getter's name.
          let owner: Ast.Node | undefined = parent.parent;
          while (owner && !this.isFunctionBoundary(owner)) owner = owner.parent;
          return owner?.kind === k.GetAccessor ? this.nameOfProperty((owner as Ast.GetAccessorDeclaration).name) : undefined;
        }
      }
      return undefined;
    }
    return undefined;
  }

  /** `done` of `cells.done = value` or `cells['done'] = value`, where `value` is the right side. */
  private assignedProperty(binary: Ast.BinaryExpression, value: Ast.Node): string | undefined {
    const k = this.kind;
    if (binary.operatorToken.kind !== k.EqualsToken || !same(binary.right, value)) return undefined;
    const left = this.skipOuter(binary.left);
    if (left.kind === k.PropertyAccessExpression) return this.nameOfProperty((left as Ast.PropertyAccessExpression).name);
    if (left.kind === k.ElementAccessExpression) return this.stringKey((left as Ast.ElementAccessExpression).argumentExpression);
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
      // `return useCallback((todo) => ..., [])`, `return useMemo(() => (todo) => ..., [])`: what the hook gives back is it.
      if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node)) {
        const hook = this.hookName((parent as Ast.CallExpression).expression);
        if (hook !== 'useCallback' && hook !== 'useMemo') return undefined;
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

  /**
   * The name of a function literal a function returns, for its fragments: the factory's
   * (`makeText`, `Factory_render`, `by` of `const by = (key) => (todo) => ...`, the outer one's
   * for one returned by a returned function), numbered where the factory returns several
   * (`pick_1`, `pick_2`), and with `_returned` where a parameter of the factory has the name of
   * one of its own (`wrap(todo)` returning `(todo) => ...`), whose fragment the factory's is.
   */
  protected returnedName(fn: FnNode): string | undefined {
    const k = this.kind;
    const factory = this.isFunctionLiteral(fn) ? this.factoryOf(fn) : undefined;
    if (!factory) return undefined;
    // (Up the functions written around it, as deep as the source nests them: no cycle, and one step per level.)
    const base = this.functionName(factory) ?? this.returnedName(factory);
    if (!base) return undefined;
    const returned = this.returnedExpressions(factory);
    const literals = returned ? this.returnedLeaves(returned).flatMap((value) => this.functionsIn(value)) : [];
    const index = literals.findIndex((other) => same(other, fn));
    const own = literals.length > 1 && index >= 0 ? `${base}_${index + 1}` : base;
    const taken = new Set(factory.parameters.flatMap((parameter) => this.namesBound(parameter.name).map((name) => name.text)));
    return fn.parameters.some((parameter) => this.namesBound(parameter.name).some((name) => taken.has(name.text))) ? `${own}_returned` : own;
  }

  /** The function literals a returned expression may give, also through `useCallback(...)` and `useMemo(() => ...)` (see `factoryOf`). */
  private functionsIn(returned: Ast.Node, depth = 0): Ast.Node[] {
    const value = this.skipOuter(returned);
    if (this.isFunctionLiteral(value)) return [value];
    if (value.kind !== this.kind.CallExpression || depth > 4) return [];
    const { expression, arguments: [made] } = value as Ast.CallExpression;
    const hook = made && this.hookName(expression);
    if (hook === 'useCallback') return this.returnedLeaves([made!]).flatMap((leaf) => this.functionsIn(leaf, depth + 1));
    const compute = hook === 'useMemo' ? this.skipOuter(made!) : undefined;
    const results = compute && this.isFunctionLiteral(compute) ? this.returnedExpressions(compute) : undefined;
    return results ? this.returnedLeaves(results).flatMap((leaf) => this.functionsIn(leaf, depth + 1)) : [];
  }

  /**
   * The name of a function literal written as an item of a list, for its fragments: that of the
   * `const` holding the list or of the function returning it, numbered by its place
   * (`const sorters = [(a: Todo) => ..., ...]`: `sorters_1`, `sorters_2`).
   */
  protected elementName(fn: FnNode): string | undefined {
    const k = this.kind;
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const list = node.parent;
    if (list?.kind !== k.ArrayLiteralExpression) return undefined;
    const index = (list as Ast.ArrayLiteralExpression).elements.findIndex((element) => same(element, node));
    // `new Map([['text', (todo) => todo.text]])` in a `const`: the Map's name and the entry's key (`fns_text`).
    const entry = this.mapEntryName(list as Ast.ArrayLiteralExpression, index);
    if (entry) return entry;
    let held: Ast.Node = list;
    while (held.parent && this.isWrapper(held.parent)) held = held.parent;
    const declaration = held.parent;
    let base: string | undefined;
    if (declaration?.kind === k.VariableDeclaration && same((declaration as Ast.VariableDeclaration).initializer, held)) {
      base = this.nameOfProperty((declaration as Ast.VariableDeclaration).name);
    } else {
      const factory = this.factoryOf(list);
      base = factory && (this.functionName(factory) ?? this.returnedName(factory));
    }
    return base && index >= 0 ? `${base}_${index + 1}` : undefined;
  }

  /** The name of a function written as a parameter's default (`(read = (todo) => todo.text) => ...` of `make`: `make_read`), for its fragment. */
  protected defaultName(fn: FnNode): string | undefined {
    const k = this.kind;
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parameter = node.parent;
    if (parameter?.kind !== k.Parameter || !same((parameter as Ast.ParameterDeclaration).initializer, node) ||
        (parameter as Ast.ParameterDeclaration).name.kind !== k.Identifier) return undefined;
    const owner = parameter.parent;
    const base = owner && this.isFnNode(owner) ? this.functionName(owner) ?? this.returnedName(owner) : undefined;
    return base && `${base}_${((parameter as Ast.ParameterDeclaration).name as Ast.Identifier).text}`;
  }

  /**
   * The functions a parameter's default may be (`read = (todo) => todo.text`), for `Host.bindersOf`: a call that passes
   * nothing there calls it. Undefined for a parameter without one.
   */
  parameterDefault(fn: FnNode, index: number): Passed & { unknown?: Ast.Node } | undefined {
    const initializer = fn.parameters[index]?.initializer;
    return initializer ? this.callbacksIn(initializer) : undefined;
  }

  /** The name of the value of a `[key, value]` entry of a `const` Map written out (`fns_text`), for its fragment; undefined for anything else. */
  private mapEntryName(pair: Ast.ArrayLiteralExpression, index: number): string | undefined {
    const k = this.kind;
    if (index !== 1 || pair.elements.length !== 2) return undefined;
    let entries: Ast.Node = pair.parent;
    if (entries?.kind !== k.ArrayLiteralExpression) return undefined;
    while (entries.parent && this.isWrapper(entries.parent)) entries = entries.parent;
    const made = entries.parent;
    if (made?.kind !== k.NewExpression || !same((made as Ast.NewExpression).arguments?.[0], entries) ||
        !this.isGlobalObject((made as Ast.NewExpression).expression, 'Map')) return undefined;
    let held: Ast.Node = made;
    while (held.parent && this.isWrapper(held.parent)) held = held.parent;
    const declaration = held.parent;
    if (declaration?.kind !== k.VariableDeclaration || !same((declaration as Ast.VariableDeclaration).initializer, held)) return undefined;
    const base = this.nameOfProperty((declaration as Ast.VariableDeclaration).name);
    const key = this.skipOuter(pair.elements[0]!);
    const spelled = key.kind === k.StringLiteral || key.kind === k.NoSubstitutionTemplateLiteral || key.kind === k.NumericLiteral
      ? (key as Ast.StringLiteral).text.replace(/\W+/g, '_') : undefined;
    const position = (entries as Ast.ArrayLiteralExpression).elements?.findIndex((element) => same(this.skipOuter(element), pair));
    return base && `${base}_${spelled || (position ?? 0) + 1}`;
  }

  /**
   * The name of a class for the fragments of its methods: its own, or for a class
   * expression without one, the `const` that holds it (`const Done = class extends Base {}`)
   * or the function that returns it (a mixin, `WithDone`).
   */
  private className(owner: Ast.ClassLikeDeclaration): string | undefined {
    const k = this.kind;
    if (owner.name) return owner.name.text;
    let node: Ast.Node = owner;
    for (let parent = node.parent; parent; node = parent, parent = node.parent) {
      if (this.isWrapper(parent)) continue;
      if (parent.kind === k.VariableDeclaration) return this.nameOfProperty((parent as Ast.VariableDeclaration).name);
      if (parent.kind === k.ReturnStatement || this.isFunctionLiteral(parent)) {
        let fn: Ast.Node | undefined = parent;
        while (fn && !this.isFnNode(fn)) fn = fn.parent;
        return fn ? this.functionName(fn as FnNode) : undefined;
      }
      return undefined;
    }
    return undefined;
  }
}
