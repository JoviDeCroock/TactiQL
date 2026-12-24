/**
 * The place a value is kept in (`placeOf`): a binding, an element of a list, a member written in a literal, a call's
 * result; and whether two places overlap.
 */
import type { FnNode, Place } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { INDEX_NAME } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { ARRAY_CALLBACKS, isExternalPath, RETURNS_RECEIVER, RETURNS_TARGET } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { QueriesAsSignals } from '../queries-as-signals.ts';

export abstract class Storage extends QueriesAsSignals {
  /** Places of expressions, by node and path (see `placeOf`). */
  private places = new Map<string, Place | null>();
  /** Declarations `readRoots` found, by key. */
  protected rootDeclarations = new Map<string, Ast.Node>();
  /** Whether the checker types a node, without null and undefined, as a list (in `MemberTypes`). */
  protected abstract isListValue(node: Ast.Node): boolean;
  /** Whether a value may be a `Map` or `Set`, whose `size` its methods change (in `CalledClasses`). */
  protected abstract isCollection(node: Ast.Node): boolean;

  // ---------------------------------------------------------------------------
  // Places: which object an expression reaches, where the compiler can tell for certain
  // ---------------------------------------------------------------------------

  /**
   * The place of the value at `path` below an expression (see `Place`), following only
   * names that cannot hold another object: a binding never assigned again, through what
   * it was declared with; a destructured binding; a member of a literal; what a project
   * function returns of a parameter; what a built-in returns of its receiver or target.
   * Undefined: a new object, or one the compiler cannot name.
   */
  protected placeOf(expression: Ast.Node, path: readonly string[] = [], depth = 0): Place | undefined {
    if (depth > 12) return undefined;
    const key = `${keyOf(expression)}|${path.join('\0')}`;
    const known = this.places.get(key);
    if (known !== undefined) return known ?? undefined;
    const found = this.findPlace(expression, path, depth);
    this.places.set(key, found ?? null);
    return found;
  }

  private findPlace(expression: Ast.Node, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.PropertyAccessExpression: {
        const access = node as Ast.PropertyAccessExpression;
        return this.placeOf(access.expression, [access.name.text, ...path], depth + 1);
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        return this.placeOf(access.expression, [this.literalKey(access.argumentExpression) ?? '*', ...path], depth + 1);
      }
      case k.ThisKeyword: {
        // An arrow's `this` is its maker's; a class field's, the instance's.
        let owner = this.functionOf(node);
        while (owner && owner.kind === k.ArrowFunction) {
          if (owner.parent?.kind === k.PropertyDeclaration) return { root: `this:${keyOf(owner.parent.parent!)}`, path };
          owner = this.functionOf(owner);
        }
        return owner ? { root: `this:${keyOf(owner)}`, path } : undefined;
      }
      case k.ObjectLiteralExpression:
      case k.ArrayLiteralExpression:
        return path.length ? this.literalPlace(node, path, depth) : undefined;
      case k.CallExpression:
        return this.returnedPlace(node as Ast.CallExpression, path, depth);
      case k.Identifier:
        return this.bindingPlace(node as Ast.Identifier, path, depth);
    }
    return undefined;
  }

  /** A binding's place: its own, or, for one never assigned again, that of what it was declared with. */
  private bindingPlace(identifier: Ast.Identifier, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const declaration = this.declarationOf(identifier);
    if (!declaration) return undefined;
    const own: Place = { root: keyOf(declaration), path };
    this.rootDeclarations.set(own.root, declaration);
    if (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement && declaration.kind !== k.Parameter) return own;
    const name = (declaration as Ast.VariableDeclaration).name;
    // Assigned again: which object it holds at the write depends on the way there.
    if (name.kind !== k.Identifier) return own;
    // A parameter of another module's function, as it is when the function starts.
    if (declaration.kind === k.Parameter && declaration.getSourceFile().fileName !== this.file) return own;
    if (!this.isConstName(name) && (declaration.getSourceFile().fileName !== this.file || this.writesOf(name).length)) return undefined;
    if (declaration.kind === k.Parameter) return this.elementPlace(declaration as Ast.ParameterDeclaration, path, depth) ?? own;
    if (declaration.kind === k.BindingElement) return this.patternPlace(declaration as Ast.BindingElement, path, depth) ?? own;
    return this.declaredPlace(declaration as Ast.VariableDeclaration, path, depth) ?? own;
  }

  /** What a variable holds: what it is declared with, or, for a `for...of` variable, an element of the list. */
  private declaredPlace(variable: Ast.VariableDeclaration, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    if (variable.initializer) return this.placeOf(variable.initializer, path, depth + 1);
    const loop = variable.parent?.parent;
    if (loop?.kind !== k.ForOfStatement || (loop as Ast.ForOfStatement).awaitModifier) return undefined;
    const list = (loop as Ast.ForOfStatement).expression;
    return this.mayBeList(list) ? this.placeOf(list, ['*', ...path], depth + 1) : undefined;
  }

  /** What the element parameter of an array method's callback holds: an element of the list (`items.forEach((item) => ...)`). */
  private elementPlace(parameter: Ast.ParameterDeclaration, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    let fn: Ast.Node = parameter.parent;
    if (!this.isFunctionLiteral(fn)) return undefined;
    while (fn.parent && this.isWrapper(fn.parent)) fn = fn.parent;
    const call = fn.parent;
    if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], fn)) return undefined;
    const member = this.calleeMember((call as Ast.CallExpression).expression);
    if (!member || !ARRAY_CALLBACKS.has(member.name ?? '') || !this.isListValue(member.receiver)) return undefined;
    const index = (parameter.parent as FnNode).parameters.findIndex((other) => same(other, parameter));
    const element = member.name!.startsWith('reduce') ? index === 1 : member.name === 'sort' || member.name === 'toSorted' ? index <= 1 : index === 0;
    return element ? this.placeOf(member.receiver, ['*', ...path], depth + 1) : undefined;
  }

  /** The place of what a destructured binding holds: through the pattern, at what it destructures. */
  private patternPlace(element: Ast.BindingElement, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const full = [...path];
    let node: Ast.Node = element;
    while (node.kind === k.BindingElement) {
      const binding = node as Ast.BindingElement;
      // A default may stand in for what is there.
      if (binding.initializer) return undefined;
      const pattern = binding.parent;
      if (pattern.kind === k.ObjectBindingPattern) {
        if (binding.dotDotDotToken) {
          // `...rest`: a new object with the other properties of the same object.
          const elements = (pattern as Ast.ObjectBindingPattern).elements;
          if (!full.length || elements.some((other) => !other.dotDotDotToken && this.nameOfProperty(other.propertyName ?? other.name) === full[0])) return undefined;
        } else {
          const name = this.nameOfProperty(binding.propertyName ?? binding.name);
          if (name === undefined) return undefined;
          full.unshift(name);
        }
      } else {
        const index = (pattern as Ast.ArrayBindingPattern).elements.findIndex((other) => same(other, binding));
        if (binding.dotDotDotToken) {
          // `...rest`: a new list of the elements from `index` on.
          const head = full[0];
          if (head === undefined || (head !== '*' && !INDEX_NAME.test(head))) return undefined;
          if (head !== '*') full[0] = String(index + Number(head));
        } else full.unshift(String(index));
      }
      node = pattern.parent;
    }
    if (node.kind === k.Parameter) {
      this.rootDeclarations.set(keyOf(node), node);
      return this.elementPlace(node as Ast.ParameterDeclaration, full, depth) ?? { root: keyOf(node), path: full };
    }
    return node.kind === k.VariableDeclaration ? this.declaredPlace(node as Ast.VariableDeclaration, full, depth) : undefined;
  }

  /** What is at `path` in a literal: a member it was made with, or what it spreads there. */
  private literalPlace(literal: Ast.Node, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const head = path[0]!;
    const rest = path.slice(1);
    if (head === '*') return undefined;
    if (literal.kind === k.ArrayLiteralExpression) {
      if (!INDEX_NAME.test(head)) return undefined;
      const elements = (literal as Ast.ArrayLiteralExpression).elements;
      const index = Number(head);
      const spread = elements.findIndex((element) => element.kind === k.SpreadElement);
      if (spread < 0 || index < spread) {
        const element = elements[index];
        return element && element.kind !== k.OmittedExpression ? this.placeOf(element, rest, depth + 1) : undefined;
      }
      // `[a, ...list]`: from the spread on, element `n` is the list's `n - spread`, when nothing follows it.
      if (spread !== elements.length - 1) return undefined;
      return this.placeOf((elements[spread] as Ast.SpreadElement).expression, [String(index - spread), ...rest], depth + 1);
    }
    // The last property that may give `head` its value; a spread only when nothing before it may.
    let found: { value: Ast.Node | undefined; spread?: true } | undefined;
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) {
        found = found ? { value: undefined } : { value: (property as Ast.SpreadAssignment).expression, spread: true };
        continue;
      }
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) found = { value: undefined };
      else if (name === head) {
        found = {
          value: property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
            : undefined,
        };
      }
    }
    if (!found?.value) return undefined;
    return found.spread ? this.placeOf(found.value, path, depth + 1) : this.placeOf(found.value, rest, depth + 1);
  }

  /**
   * The place of what a call returns, when it is something it was given: a built-in's
   * receiver (`list.sort()`) or target (`Object.assign(x, ...)`), the parameter a
   * project function returns (or a module-level object it returns).
   */
  private returnedPlace(call: Ast.CallExpression, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const target = this.calleeTarget(call.expression);
    if (!target) return undefined;
    const handle = target.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    if (!handle || isExternalPath(handle.path)) {
      const owner = target.receiver?.kind === k.Identifier ? (target.receiver as Ast.Identifier).text : undefined;
      if (owner === 'Object' && RETURNS_TARGET.has(target.text) && call.arguments[0]) return this.placeOf(call.arguments[0], path, depth + 1);
      if (target.receiver && RETURNS_RECEIVER.has(target.text) && (this.mayBeList(target.receiver) || this.isCollection(target.receiver))) {
        return this.placeOf(target.receiver, path, depth + 1);
      }
      // `list.at(0)` is `list[0]`.
      const index = target.text === 'at' && call.arguments.length === 1 ? this.literalKey(call.arguments[0]!) : undefined;
      if (target.receiver && index !== undefined && INDEX_NAME.test(index) && this.mayBeList(target.receiver)) {
        return this.placeOf(target.receiver, [index, ...path], depth + 1);
      }
      return undefined;
    }
    const callees = this.calleeBodies(call);
    const fn = callees.length === 1 ? callees[0]! : undefined;
    const returned = fn && this.returnedExpressions(fn);
    if (!fn || returned?.length !== 1) return undefined;
    const inner = this.placeOf(returned[0]!, path, depth + 1);
    const declaration = inner && this.rootDeclarations.get(inner.root);
    if (!inner || !declaration) return undefined;
    // A binding from outside the function (a module's, or one it closes over) is the same at every call.
    if (declaration.kind !== k.Parameter || !same(declaration.parent, fn)) return within(declaration, fn) ? undefined : inner;
    const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
    const args = call.arguments;
    if (index < 0 || (declaration as Ast.ParameterDeclaration).dotDotDotToken || !args[index] || args.slice(0, index + 1).some((arg) => arg.kind === k.SpreadElement)) {
      return undefined;
    }
    return this.placeOf(args[index]!, inner.path, depth + 1);
  }

  /** The first line of a node's code, shortened, for messages. */
  /** The first line of a node of any module, shortened, for messages. */
  protected foreignText(node: Ast.Node): string {
    const source = node.getSourceFile();
    const first = source.text.slice(node.getStart(source), node.end).split('\n')[0]!.trim();
    return first.length > 60 ? `${first.slice(0, 57)}...` : first;
  }

  protected codeLine(node: Ast.Node): string {
    const first = this.text(node).split('\n')[0]!.trim();
    return first.length > 60 ? `${first.slice(0, 57)}...` : first;
  }
}
