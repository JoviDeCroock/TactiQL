/**
 * Values computed for an argument: defaults of parameters and patterns, literals, and operators over arguments
 * (`computedOver`).
 */
import type { GraphQLInputType } from 'graphql';
import type { FieldSite, FnNode, ParamPath } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { NO_DEFAULT } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import type { PropertyNames } from '../../checker/facts.ts';
import { atomicText, computedKey, defaultsKey, slotKey, type ArgSlot, type ArgValue, type ComputedArgument, type FragmentIR, type JsLiteral, type SlotDefault, type SlotDefaults } from '../../ir.ts';
import { literalToValue } from '../../shared/literal.ts';
import { graphqlName } from '../../project/module-names.ts';
import { same } from '../../shared/node-keys.ts';
import { Storage } from './storage.ts';

export abstract class Defaults extends Storage {
  /** See `binaryOperators`. */
  private computedOperators: ReadonlyMap<number, string> | undefined;
  /** One of the language's conversions on primitives (`Number(n)`, `text.trim()`): `quiet` when it cannot throw (in `PureCalls`). */
  protected abstract pureCall(node: Ast.Node): 'quiet' | 'throws' | undefined;
  /** The value of an expression made of literals, constants, `+ - / %` and templates (in `ArgumentSites`). */
  protected abstract fold(expression: Ast.Node, depth: number): string | number | undefined;
  /** A literal, under parentheses and `as` (in `Assignments`). */
  protected abstract isLiteralish(node: Ast.Node): boolean;
  /** The function a declaration is local to, or its module (in `RunOrder`). */
  protected abstract scopeNode(declaration: Ast.Node): Ast.Node;
  /** A name both sides have (`*` (in `FieldSites`). */
  protected abstract overlap(write: PropertyNames, read: PropertyNames): string | undefined;
  /** The writes code in `container` makes, by property name (functions made in it included, `skip` left out) (in `FieldSites`). */
  protected abstract fieldSitesIn(container: Ast.Node, skip?: Ast.Node): { sites: readonly FieldSite[]; pending: ReadonlySet<string> };
  /** The node a chain of member reads starts from, and the names read from it (`*` for a key that is not a literal) (in `Aliases`). */
  protected abstract chainOf(expression: Ast.Node): { root: Ast.Node; steps: string[] };
  /** Whether an expression may be null or undefined by the types it is declared with (in `PassedArguments`). */
  protected abstract mayBeNullish(expression: Ast.Node): boolean;

  /** Whether a call's value is thrown away (`list.sort();`, `void x.push(1)`). */
  protected resultUnused(call: Ast.Node): boolean {
    let node = call;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    return !!parent && (parent.kind === this.kind.ExpressionStatement || parent.kind === this.kind.VoidExpression);
  }

  /** Whether a value is only tested (`!x`, `x === y`, `typeof x`, `if (x)`), not handed on. */
  protected onlyTested(node: Ast.Node): boolean {
    const k = this.kind;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    if (!parent) return false;
    if (parent.kind === k.PrefixUnaryExpression && (parent as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) return true;
    if (parent.kind === k.TypeOfExpression) return true;
    if (parent.kind === k.BinaryExpression) {
      const binary = parent as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if ([k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken, k.InstanceOfKeyword].includes(operator)) return true;
      return operator === k.InKeyword && same(binary.right, node);
    }
    if (parent.kind === k.IfStatement || parent.kind === k.WhileStatement || parent.kind === k.DoStatement) return same((parent as Ast.IfStatement).expression, node);
    if (parent.kind === k.ConditionalExpression) return same((parent as Ast.ConditionalExpression).condition, node);
    return false;
  }

  /**
   * Whether code in a binding's scope writes a name on the way to `path` in its object
   * (`c.x = other` for `c.x.y`), so that what is there may not be what it was made with.
   */
  protected memberWritten(declaration: Ast.VariableDeclaration, path: readonly string[]): boolean {
    const k = this.kind;
    const name = declaration.name as Ast.Identifier;
    for (const site of this.fieldSitesIn(this.scopeNode(declaration)).sites) {
      if (!site.receiver) continue;
      const { root, steps } = this.chainOf(site.receiver);
      if (root.kind !== k.Identifier || (root as Ast.Identifier).text !== name.text || !same(this.declarationOf(root), declaration)) continue;
      const full = [...steps, ...(site.path ?? [])];
      if (full.length >= path.length) continue;
      if (!full.every((step, index) => step === '*' || path[index] === '*' || step === path[index])) continue;
      const next = path[full.length]!;
      if (next === '*' || this.overlap(site.names, { names: new Set([next]) }) !== undefined) return true;
    }
    return false;
  }

  /**
   * Whether what an async function called (not awaited) at `call` writes after it first
   * suspends can only happen after `read`: both are in the same function, which cannot
   * suspend between the two (no `await` or `yield` after the call and before the read,
   * nor in a loop around the read), so the caller reaches the read before the called
   * function resumes.
   */
  protected resumesAfter(call: Ast.Node, read: Ast.Node): boolean {
    const k = this.kind;
    const home = this.functionOf(call);
    if (!home || !same(this.functionOf(read), home) || call.end > read.getStart(this.sourceFile)) return false;
    const loops = new Set<number>([k.ForStatement, k.ForInStatement, k.ForOfStatement, k.WhileStatement, k.DoStatement]);
    const around: Ast.Node[] = [];
    for (let node = read.parent; node && !same(node, home); node = node.parent) if (loops.has(node.kind)) around.push(node);
    let suspends = false;
    const visit = (node: Ast.Node): void => {
      if (suspends || (this.isFunctionBoundary(node) && !same(node, home))) return;
      const suspension = node.kind === k.AwaitExpression || node.kind === k.YieldExpression ||
        (node.kind === k.ForOfStatement && !!(node as Ast.ForOfStatement).awaitModifier);
      const start = node.getStart(this.sourceFile);
      if (suspension && ((start > call.end && start < read.getStart(this.sourceFile)) || around.some((loop) => within(node, loop)))) {
        suspends = true;
        return;
      }
      node.forEachChild(visit);
    };
    home.forEachChild(visit);
    return !suspends;
  }

  protected mayBeObject(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.mayBeObject(member));
    const objectLike = TypeFlags.Object | TypeFlags.Intersection | TypeFlags.TypeParameter | TypeFlags.Any |
      TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.IndexedAccess | TypeFlags.Conditional | TypeFlags.Substitution;
    return !!(type.flags & objectLike);
  }

  /** The name callers know a slot by, which also names its fragment argument. */
  protected slotLabel(param: ParamPath): string {
    if (param.path.length) return graphqlName(param.path.join('_'));
    const name = param.fn.parameters[param.index]?.name;
    return name && name.kind === this.kind.Identifier ? graphqlName((name as Ast.Identifier).text) : `arg${param.index}`;
  }

  /**
   * The defaults a slot reference gets on its way from the parameter, one per level of
   * its path: `function f({ a: { b = 1 } = {} })` gives `b` none, `{}` and 1. Followed
   * through `const` aliases (`const c = b`). Undefined when the way cannot be followed.
   */
  private slotDefaults(expression: Ast.Node, depth = 0): SlotDefault[] | undefined {
    if (depth > 16) return undefined;
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.PropertyAccessExpression) {
      const base = this.slotDefaults((node as Ast.PropertyAccessExpression).expression, depth + 1);
      return base && [...base, NO_DEFAULT];
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration) return undefined;
    if (declaration.kind === k.Parameter) return [this.defaultOf((declaration as Ast.ParameterDeclaration).initializer)];
    if (declaration.kind === k.BindingElement) return this.elementDefaults(declaration as Ast.BindingElement, depth + 1);
    if (declaration.kind === k.VariableDeclaration) {
      const initializer = (declaration as Ast.VariableDeclaration).initializer;
      return initializer && this.slotDefaults(initializer, depth + 1);
    }
    return undefined;
  }

  private elementDefaults(element: Ast.BindingElement, depth: number): SlotDefault[] | undefined {
    const k = this.kind;
    const pattern = element.parent;
    const owner = pattern.parent;
    if (pattern.kind !== k.ObjectBindingPattern || element.dotDotDotToken || depth > 16) return undefined;
    let base: SlotDefault[] | undefined;
    if (owner.kind === k.Parameter) base = [this.defaultOf((owner as Ast.ParameterDeclaration).initializer)];
    else if (owner.kind === k.BindingElement) base = this.elementDefaults(owner as Ast.BindingElement, depth + 1);
    else if (owner.kind === k.VariableDeclaration) {
      const initializer = (owner as Ast.VariableDeclaration).initializer;
      base = initializer && this.slotDefaults(initializer, depth + 1);
    }
    return base && [...base, this.defaultOf(element.initializer)];
  }

  private defaultOf(initializer: Ast.Node | undefined): SlotDefault {
    if (!initializer) return NO_DEFAULT;
    const literal = this.literalOf(initializer);
    if (!literal) return { kind: 'dynamic', text: this.text(initializer) };
    return literal.value === undefined ? NO_DEFAULT : { kind: 'literal', value: literal.value };
  }

  /** `slotDefaults`, or a default nobody can know where the way cannot be followed. */
  protected defaultsOf(expression: Ast.Node, param: ParamPath): SlotDefaults {
    // A member of an arguments object (`todo.comments(options)` for `options.first`): one level deeper, without a default of its own.
    const written = this.slotDefaults(expression);
    const defaults = written && written.length === param.path.length ? [...written, NO_DEFAULT] : written;
    if (defaults && defaults.length === param.path.length + 1) return defaults;
    const unknown: SlotDefault = { kind: 'dynamic', text: this.text(expression) };
    return Array.from({ length: param.path.length + 1 }, () => unknown);
  }

  /**
   * The JavaScript value of an expression that is known at compile time: literals,
   * arrays and objects of literals, and anything the checker types as a single literal
   * (`const SHOW = true`). `{ value: undefined }` is a known `undefined`.
   */
  protected literalOf(expression: Ast.Node): { value: JsLiteral | undefined } | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.NullKeyword:
        return { value: null };
      case k.TrueKeyword:
        return { value: true };
      case k.FalseKeyword:
        return { value: false };
      case k.NumericLiteral:
        return { value: Number((node as Ast.NumericLiteral).text) };
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral:
        return { value: (node as Ast.StringLiteral).text };
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.MinusToken && unary.operand.kind === k.NumericLiteral) {
          return { value: -Number((unary.operand as Ast.NumericLiteral).text) };
        }
        break;
      }
      case k.Identifier:
        if ((node as Ast.Identifier).text === 'undefined') return { value: undefined };
        break;
      case k.ArrayLiteralExpression: {
        const items: JsLiteral[] = [];
        for (const element of (node as Ast.ArrayLiteralExpression).elements) {
          if (element.kind === k.SpreadElement || element.kind === k.OmittedExpression) return undefined;
          const item = this.literalOf(element);
          if (!item) return undefined;
          items.push(item.value ?? null);
        }
        return { value: items };
      }
      case k.ObjectLiteralExpression: {
        const fields: Record<string, JsLiteral> = {};
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          let value: Ast.Node | undefined;
          if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
          else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
          if (name === undefined || !value) return undefined;
          const field = this.literalOf(value);
          if (!field) return undefined;
          if (field.value !== undefined) fields[name] = field.value;
        }
        return { value: fields };
      }
    }
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(node);
    if (type.flags & TypeFlags.NumberLiteral) return { value: (type as Sync.NumberLiteralType).value };
    if (type.flags & TypeFlags.StringLiteral) return { value: (type as Sync.StringLiteralType).value };
    if (type.flags & TypeFlags.BooleanLiteral) return { value: (type as Sync.BooleanLiteralType).value };
    if (type.flags & TypeFlags.Null) return { value: null };
    if (type.flags & TypeFlags.Undefined) return { value: undefined };
    return undefined;
  }

  protected argumentName(fragment: FragmentIR, base: string): string {
    let name = base;
    for (let suffix = 2; fragment.arguments.some((arg) => arg.name === name); suffix++) name = `${base}_${suffix}`;
    return name;
  }

  /** A slot used inside field arguments: `todo.comments({ first: comments })`. */
  protected valueArgument(fragment: FragmentIR, param: ParamPath, expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
    const label = this.slotLabel(param);
    const defaults = this.defaultsOf(expression, param);
    const fallback = defaults.at(-1)!;
    if (fallback.kind === 'dynamic') {
      this.report('error', codes.dynamicInFragment, expression,
        `"${label}" cannot be a fragment argument because its default value (${fallback.text}) is not a literal. ` +
        'Use a literal default, or compute the value in the parent and pass it in.', { recipe: 'literal-default' });
      return undefined;
    }
    let defaultValue: ArgValue | undefined;
    if (fallback.kind === 'literal') {
      defaultValue = literalToValue(fallback.value, type);
      if (!defaultValue) {
        this.report('error', codes.dynamicInFragment, expression,
          `The default value of "${label}" is not a valid ${String(type)}, so it cannot be a fragment argument. Give it a literal default of that type.`,
          { recipe: 'literal-default' });
        return undefined;
      }
    }
    const slot: ArgSlot = { index: param.index, path: param.path };
    const key = slotKey(slot);
    const printedType = String(type);
    // One argument per slot and GraphQL type, so every use type-checks in GraphQL too.
    const existing = fragment.arguments.find(
      (arg) => arg.use === 'value' && !arg.computed && arg.type === printedType && slotKey(arg.slot) === key,
    );
    if (existing) {
      if (defaultsKey(existing.defaults) !== defaultsKey(defaults)) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${label}" is read with different default values in ${fragment.name}. Give it one literal default.`, { recipe: 'literal-default' });
        return undefined;
      }
      return { kind: 'variable', name: existing.name };
    }
    const name = this.argumentName(fragment, label);
    fragment.arguments.push({ name, slot, use: 'value', type: printedType, default: defaultValue, defaults });
    return { kind: 'variable', name };
  }

  /**
   * A field argument computed from the function's props with operators that run none of
   * the program's code (`size: n * 2`, `big ? 64 : 32`): a fragment argument whose value
   * each spread computes from what it passes for those props (see `link.ts`). Undefined
   * when the expression reads no prop; the first part that is something else otherwise.
   */
  protected computedArgument(
    fragment: FragmentIR, fn: FnNode, expression: Ast.Node, type: GraphQLInputType, path: readonly string[], member?: string,
  ): ArgValue | { fail: Ast.Node; prop: string; ambient?: true } | undefined {
    const over = this.computedOver(fn, expression, member);
    if (!over || !('computed' in over)) return over;
    const { computed } = over;
    const printedType = String(type);
    const key = computedKey(computed);
    const existing = fragment.arguments.find((arg) => arg.computed && arg.type === printedType && computedKey(arg.computed) === key);
    if (existing) return { kind: 'variable', name: existing.name };
    const name = this.argumentName(fragment, graphqlName(path[path.length - 1]!));
    fragment.arguments.push({ name, slot: computed.leaves[0]!.slot, use: 'value', type: printedType, default: undefined, defaults: computed.leaves[0]!.defaults, computed });
    return { kind: 'variable', name };
  }

  /**
   * An expression as a computation over the props of `fn` (see `ComputedArgument`), or
   * the first part of it that cannot be one; undefined when it reads no prop. With `member`,
   * the expression is an arguments object, and the computation is of that member of it: each
   * side of `?:` an object literal (`big ? { size: 96 } : { size: 32 }` is `big ? 96 : 32`).
   */
  protected computedOver(fn: FnNode, expression: Ast.Node, member?: string): { computed: ComputedArgument } | { fail: Ast.Node; prop: string; ambient?: true } | undefined {
    const leaves: { slot: ArgSlot; defaults: SlotDefaults; label: string; node: Ast.Node }[] = [];
    const template: (string | number)[] = [];
    let failed: { fail: Ast.Node; ambient?: true } | undefined;
    const fail = (node: Ast.Node, ambient?: true): false => {
      failed ??= ambient ? { fail: node, ambient } : { fail: node };
      return false;
    };
    const k = this.kind;
    // An operand that is itself an operation is written in parentheses; a name or literal is not.
    const compound = (node: Ast.Node) => {
      let inner = this.skipOuter(node);
      while (inner.kind === k.ParenthesizedExpression) inner = this.skipOuter((inner as Ast.ParenthesizedExpression).expression);
      return inner.kind === k.BinaryExpression || inner.kind === k.ConditionalExpression || inner.kind === k.PrefixUnaryExpression;
    };
    const operand = (node: Ast.Node, depth: number): boolean => {
      if (!compound(node)) return visit(node, depth);
      template.push('(');
      if (!visit(node, depth)) return false;
      template.push(')');
      return true;
    };
    const visit = (expression: Ast.Node, depth: number): boolean => {
      if (depth > 32) return fail(expression);
      const node = this.skipOuter(expression);
      if (node.kind === k.ParenthesizedExpression) return visit((node as Ast.ParenthesizedExpression).expression, depth + 1);
      const literal = this.isLiteralish(node) || node.kind === k.PrefixUnaryExpression || node.kind === k.BinaryExpression || node.kind === k.TemplateExpression
        ? undefined : this.fold(node, 0);
      if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
        const param = this.slotOf(node, fn);
        if (param) {
          const defaults = this.defaultsOf(node, param);
          // A prop holding an object converts with the program's code (`valueOf`, `toString`).
          const leafType = this.typeAt(node);
          if (defaults.some((each) => each.kind === 'dynamic') || this.mayBeObject(leafType)) return fail(node);
          const slot: ArgSlot = { index: param.index, path: param.path };
          let index = leaves.findIndex((leaf) => slotKey(leaf.slot) === slotKey(slot) && defaultsKey(leaf.defaults) === defaultsKey(defaults));
          if (index < 0) index = leaves.push({ slot, defaults, label: this.referenceText(node), node }) - 1;
          template.push(index);
          return true;
        }
        if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined' && !this.declarationOf(node)) {
          template.push('undefined');
          return true;
        }
        // The length of what a conversion gives (`label.trim().length`), a string or a list it made.
        if (node.kind === k.PropertyAccessExpression && (node as Ast.PropertyAccessExpression).name.text === 'length') {
          const access = node as Ast.PropertyAccessExpression;
          const made = this.skipOuter(access.expression);
          if (made.kind === k.CallExpression && this.pureCall(made) === 'quiet' && !this.mayBeNullish(made)) {
            template.push('(');
            if (!visit(made, depth + 1)) return false;
            template.push(`)${access.questionDotToken ? '?.' : '.'}length`);
            return true;
          }
        }
        if (literal !== undefined) {
          template.push(atomicText(JSON.stringify(literal)));
          return true;
        }
        const ambient = this.ambientOf(node);
        return fail(node, ambient && !('fail' in ambient) ? true : undefined);
      }
      switch (node.kind) {
        case k.NumericLiteral:
          template.push(atomicText(String(Number((node as Ast.NumericLiteral).text))));
          return true;
        case k.StringLiteral:
        case k.NoSubstitutionTemplateLiteral:
          template.push(JSON.stringify((node as Ast.StringLiteral).text));
          return true;
        case k.TrueKeyword:
          template.push('true');
          return true;
        case k.FalseKeyword:
          template.push('false');
          return true;
        case k.NullKeyword:
          template.push('null');
          return true;
        case k.PrefixUnaryExpression: {
          const unary = node as Ast.PrefixUnaryExpression;
          const operator = unary.operator === k.MinusToken ? '-' : unary.operator === k.PlusToken ? '+'
            : unary.operator === k.ExclamationToken ? '!' : unary.operator === k.TildeToken ? '~' : undefined;
          if (!operator) return fail(node);
          template.push(operator);
          return operand(unary.operand, depth + 1);
        }
        case k.BinaryExpression: {
          const binary = node as Ast.BinaryExpression;
          const operator = this.binaryOperators().get(binary.operatorToken.kind as number);
          if (!operator) return fail(node);
          if (!operand(binary.left, depth + 1)) return false;
          template.push(` ${operator} `);
          return operand(binary.right, depth + 1);
        }
        case k.ConditionalExpression: {
          const conditional = node as Ast.ConditionalExpression;
          if (!operand(conditional.condition, depth + 1)) return false;
          template.push(' ? ');
          if (!operand(conditional.whenTrue, depth + 1)) return false;
          template.push(' : ');
          return operand(conditional.whenFalse, depth + 1);
        }
        case k.CallExpression: {
          // One of the language's conversions that cannot throw on the primitives props are (`Number(size)`, `label.trim()`):
          // the parent computes it as it is. A global by `globalThis`, which a binding of the parent's module cannot shadow.
          const call = node as Ast.CallExpression;
          if (this.pureCall(call) !== 'quiet') return fail(node);
          const callee = this.skipOuter(call.expression);
          if (callee.kind === k.Identifier) template.push(`globalThis.${(callee as Ast.Identifier).text}(`);
          else {
            const access = callee as Ast.PropertyAccessExpression;
            const receiver = this.skipOuter(access.expression);
            const owner = receiver.kind === k.Identifier ? (receiver as Ast.Identifier).text : undefined;
            if ((owner === 'Math' || owner === 'Number') && this.isGlobalObject(receiver, owner)) template.push(`globalThis.${owner}.${access.name.text}(`);
            else {
              // A receiver that may be missing throws in the child's code too, where something narrowed it first.
              if (!access.questionDotToken && this.mayBeNullish(access.expression)) return fail(node);
              template.push('(');
              if (!visit(access.expression, depth + 1)) return false;
              template.push(`)${access.questionDotToken ? '?.' : '.'}${access.name.text}(`);
            }
          }
          for (const [index, argument] of call.arguments.entries()) {
            if (index) template.push(', ');
            if (!visit(argument, depth + 1)) return false;
          }
          template.push(')');
          return true;
        }
        case k.TemplateExpression: {
          // `${n}px` converts as "" + n does for the primitives leaves are.
          const written = node as Ast.TemplateExpression;
          template.push(`(${JSON.stringify(written.head.text)}`);
          for (const span of written.templateSpans) {
            template.push(' + ');
            if (!operand(span.expression, depth + 1)) return false;
            template.push(` + ${JSON.stringify(span.literal.text)}`);
          }
          template.push(')');
          return true;
        }
      }
      if (literal !== undefined) {
        template.push(atomicText(JSON.stringify(literal)));
        return true;
      }
      return fail(node);
    };
    // The member of an arguments object: through parentheses and each side of `?:`, the value of its property in an
    // object literal (`undefined` where it has none), the last one written. Nothing else: a spread or a method may set it.
    const project = (expression: Ast.Node, name: string, depth: number): boolean => {
      if (depth > 32) return fail(expression);
      const node = this.skipOuter(expression);
      if (node.kind === k.ParenthesizedExpression) return project((node as Ast.ParenthesizedExpression).expression, name, depth + 1);
      if (node.kind === k.ConditionalExpression) {
        const conditional = node as Ast.ConditionalExpression;
        if (!operand(conditional.condition, depth + 1)) return false;
        template.push(' ? (');
        if (!project(conditional.whenTrue, name, depth + 1)) return false;
        template.push(') : (');
        if (!project(conditional.whenFalse, name, depth + 1)) return false;
        template.push(')');
        return true;
      }
      if (node.kind !== k.ObjectLiteralExpression) {
        const ambient = node.kind === k.Identifier || node.kind === k.PropertyAccessExpression ? this.ambientOf(node) : undefined;
        return fail(node, ambient && !('fail' in ambient) ? true : undefined);
      }
      let value: Ast.Node | undefined;
      for (const property of (node as Ast.ObjectLiteralExpression).properties) {
        if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return fail(property);
        const written = this.nameOfProperty((property as Ast.PropertyAssignment).name);
        if (written === undefined) return fail(property);
        if (written === name) value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name;
      }
      if (!value) {
        template.push('undefined');
        return true;
      }
      return operand(value, depth + 1);
    };
    const complete = member === undefined ? visit(expression, 0) : project(expression, member, 0);
    // A prop after the part that failed: named all the same.
    if (!complete && !leaves.length) {
      // (A method called on a prop, `size.toFixed(2)`: the prop is its receiver.)
      const callee = (reference: Ast.Node) => reference.parent?.kind === this.kind.CallExpression && same((reference.parent as Ast.CallExpression).expression, reference) &&
        reference.kind === this.kind.PropertyAccessExpression ? (reference as Ast.PropertyAccessExpression).expression : reference;
      const prop = this.referencesIn(expression).map(callee).find((reference) => this.slotOf(reference, fn));
      return prop && failed ? { ...failed, prop: this.referenceText(prop) } : undefined;
    }
    if (!leaves.length) return undefined;
    if (!complete) return failed && { ...failed, prop: leaves[0]!.label };
    // Adjacent texts joined, so the same computation is one key however it was visited.
    const joined: (string | number)[] = [];
    for (const part of template) {
      if (typeof part === 'string' && typeof joined.at(-1) === 'string') joined[joined.length - 1] += part;
      else joined.push(part);
    }
    return { computed: { template: joined, leaves: leaves.map(({ slot, defaults, label }) => ({ slot, defaults, label })) } };
  }

  /** The binary operators of a computed argument (see `computedArgument`), by token kind: none runs the program's code on primitives. */
  private binaryOperators(): ReadonlyMap<number, string> {
    if (this.computedOperators) return this.computedOperators;
    const k = this.kind;
    const pairs: [number, string][] = [
      [k.PlusToken, '+'], [k.MinusToken, '-'], [k.AsteriskToken, '*'], [k.SlashToken, '/'], [k.PercentToken, '%'], [k.AsteriskAsteriskToken, '**'],
      [k.LessThanToken, '<'], [k.GreaterThanToken, '>'], [k.LessThanEqualsToken, '<='], [k.GreaterThanEqualsToken, '>='],
      [k.EqualsEqualsToken, '=='], [k.ExclamationEqualsToken, '!='], [k.EqualsEqualsEqualsToken, '==='], [k.ExclamationEqualsEqualsToken, '!=='],
      [k.AmpersandAmpersandToken, '&&'], [k.BarBarToken, '||'], [k.QuestionQuestionToken, '??'],
      [k.AmpersandToken, '&'], [k.BarToken, '|'], [k.CaretToken, '^'], [k.LessThanLessThanToken, '<<'], [k.GreaterThanGreaterThanToken, '>>'],
      [k.GreaterThanGreaterThanGreaterThanToken, '>>>'],
    ];
    return (this.computedOperators = new Map(pairs));
  }
}
