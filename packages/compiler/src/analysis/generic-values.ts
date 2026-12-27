/**
 * Where the data a generic function is given goes in its body (`checkBody`), from the side of the values: the bindings
 * and containers it is put into, the keys it is read by, what a function written in the body returns. `GenericWalk`
 * walks the uses from the parameter; this holds what that walk has found so far.
 */
import type { Ast } from '../checker/backend.ts';
import type { EffectKey, EffectRead, Effects, Flow, GenericFn, Relations, Unresolved, UnresolvedKind } from './generic-effects.ts';

/**
 * What a value in the body is: one item, a list of items, a container the function made with items somewhere in it,
 * a list's `entries()`, or one `[index, item]` entry of them.
 */
export type Role = 'item' | 'list' | 'box' | 'pairs' | 'pair';

/** Methods of a list that hand each item to their callback's first parameter. */
export const ITEM_CALLBACKS = new Set(['forEach', 'map', 'flatMap', 'filter', 'find', 'findLast', 'findIndex', 'findLastIndex', 'some', 'every', 'sort', 'toSorted']);
/** Methods of a list whose result is a list of its items. */
export const LIST_RESULTS = new Set(['filter', 'slice', 'concat', 'toSorted', 'toReversed', 'sort', 'reverse', 'values', 'splice', 'toSpliced', 'with', 'fill', 'copyWithin']);
/** Methods of a list whose result is one of its items. */
export const ITEM_RESULTS = new Set(['find', 'findLast', 'at', 'pop', 'shift']);
/** Methods of a list that read no item. */
export const NO_ITEM = new Set(['some', 'every', 'findIndex', 'findLastIndex', 'forEach', 'keys', 'indexOf', 'lastIndexOf', 'includes', 'join']);
/** Methods that put their arguments into the container they are called on. */
export const FILLERS = new Set(['push', 'unshift', 'set', 'add']);
/** Methods that put their arguments from this position on into the list they are called on, or into the copy they return. */
export const INSERTS: Readonly<Record<string, { from: number; copy: boolean }>> = {
  splice: { from: 2, copy: false }, toSpliced: { from: 2, copy: true }, with: { from: 1, copy: true }, fill: { from: 0, copy: false },
};
/** Methods of a container whose result holds what it holds. */
export const BOX_RESULTS = new Set(['get', 'at', 'values', 'entries', 'keys', 'find', 'findLast', 'filter', 'slice', 'concat', 'flat',
  'pop', 'shift', 'splice', 'toSpliced', 'with', 'fill', 'copyWithin', 'reverse', 'toReversed', 'sort', 'toSorted']);
/** Methods of a container that hand nothing it holds on. */
export const BOX_QUIET = new Set(['has', 'delete', 'clear', 'includes', 'indexOf']);
/** Built-ins that make a container of what their first argument iterates. */
export const CONTAINER_OF = new Set(['Array.from', 'Set', 'Map', 'Object.values', 'Object.entries']);
/** Built-ins that read every field of the object they are handed, or list its own keys (`lists`). */
export const WHOLE: Record<string, { reader: string; lists: boolean }> = {
  'JSON.stringify': { reader: 'JSON.stringify()', lists: false },
  'Response.json': { reader: 'Response.json()', lists: false },
  'Object.keys': { reader: 'Object.keys()', lists: true },
  'Object.values': { reader: 'Object.values()', lists: true },
  'Object.entries': { reader: 'Object.entries()', lists: true },
  'Object.getOwnPropertyNames': { reader: 'Object.getOwnPropertyNames()', lists: true },
  'Object.getOwnPropertyDescriptors': { reader: 'Object.getOwnPropertyDescriptors()', lists: true },
  'Reflect.ownKeys': { reader: 'Reflect.ownKeys()', lists: true },
};
export const DEPTH = 6;
/** How many uses of the data one walk visits before it stops and says so. */
export const VISITS = 4000;

export abstract class GenericValues {
  protected readonly k: typeof Ast.SyntaxKind;
  protected readonly reads: EffectRead[] = [];
  protected readonly transfers: Ast.Node[] = [];
  protected readonly sources: number[] = [];
  protected readonly unresolved: Unresolved[] = [];
  /** See `Effects.kept`. */
  protected readonly kept: Ast.Node[] = [];
  protected readonly parameter: Ast.ParameterDeclaration | undefined;
  protected readonly seen = new Set<string>();
  // Callbacks of built-in list methods whose parameters are followed, and the call whose result their return makes.
  protected readonly callbacks = new Map<Ast.Node, { call: Ast.CallExpression; method: string }>();
  protected readonly work: { node: Ast.Node; role: Role }[] = [];
  // Values put into a container this function makes, from the container's side: each is an item, a list or a container
  // of them, a new empty container, or holds no object, checked when the walk is done.
  protected readonly putIn: Ast.Node[] = [];
  protected readonly transferRoles = new Set<Role>();
  // Calls of this function with the data, as it is walked: the keys they pass are bound when the walk is done.
  protected readonly selfCalls: Ast.CallExpression[] = [];

  protected readonly fn: GenericFn;
  protected readonly relations: Relations;
  protected readonly flow: Flow;

  constructor(fn: GenericFn, relations: Relations, flow: Flow) {
    this.fn = fn;
    this.relations = relations;
    this.flow = flow;
    this.k = relations.kind;
    this.parameter = fn.parameters[flow.index];
  }

  protected key(node: Ast.Node) {
    return `${node.pos}:${node.end}:${node.kind}`;
  }

  protected push(node: Ast.Node, role: Role) {
    const { k, relations, seen, work } = this;
    // (What a container holds, typed as one item, `[...new Set(items)]`'s elements, `store.get(0)`: an item.)
    // (Not a copy of its fields, `{ ...item }`, which stays a container of it.)
    if (role === 'box' && node.kind !== k.ObjectLiteralExpression && relations.isItem(node)) role = 'item';
    const id = `${this.key(node)}:${role}`;
    if (seen.has(id)) return;
    seen.add(id);
    work.push({ node, role });
  }

  protected fail(at: Ast.Node, why: string, kind: UnresolvedKind = 'shape',
    where?: { store?: string; parameter?: number; handed?: boolean; reader?: string; lists?: boolean; place?: string; typed?: string }): void {
    const { unresolved } = this;
    unresolved.push({ at, why, kind, ...where });
  }

  protected isWrapper(node: Ast.Node) {
    const { k } = this;
    return node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression ||
      node.kind === k.AsExpression || node.kind === k.SatisfiesExpression || node.kind === k.TypeAssertionExpression;
  }

  protected skipOuter(node: Ast.Node): Ast.Node {
    return (this.isWrapper(node) ? this.skipOuter((node as Ast.ParenthesizedExpression).expression) : node);
  }

  protected isFunction(node: Ast.Node): node is Ast.ArrowFunction | Ast.FunctionExpression {
    const { k } = this;
    return node.kind === k.ArrowFunction || node.kind === k.FunctionExpression;
  }

  /** The binding a name declares: its uses get the role. A pattern is taken apart; anything else is not followed. */
  protected bind(name: Ast.BindingName, role: Role, at: Ast.Node) {
    const { k, relations, reads } = this;
    if (name.kind === k.Identifier) {
      for (const use of relations.uses(name as Ast.Identifier)) this.push(use, role);
      return;
    }
    if (name.kind === k.ArrayBindingPattern && (role === 'list' || role === 'pair')) {
      for (const [index, element] of (name as Ast.ArrayBindingPattern).elements.entries()) {
        if (element.kind !== k.BindingElement) continue;
        const binding = element as Ast.BindingElement;
        // (`const [, second] = items`. A default, `const [first = other] = items`, is a value beside the data.)
        if (!binding.name) continue;
        if (binding.initializer) this.putIn.push(binding.initializer);
        // `const [first, ...rest] = items`; `for (const [index, item] of items.entries())`.
        if (role === 'pair') {
          if (index === 1 && !binding.dotDotDotToken) this.bind(binding.name, 'item', binding);
          else if (index > 1 || binding.dotDotDotToken) return this.fail(binding, 'it takes apart an entry of the list');
        } else this.bind(binding.name, binding.dotDotDotToken ? 'list' : 'item', binding);
      }
      return;
    }
    if ((name.kind === k.ArrayBindingPattern || name.kind === k.ObjectBindingPattern) && role === 'box') {
      // `const [open, closed] = acc`: each part holds what the container holds.
      for (const element of (name as Ast.ArrayBindingPattern | Ast.ObjectBindingPattern).elements) {
        if (element.kind !== k.BindingElement) continue;
        const binding = element as Ast.BindingElement;
        if (!binding.name) continue;
        if (binding.initializer) this.putIn.push(binding.initializer);
        // (`[index, item]` of an entry: the index holds no object.)
        if (binding.name.kind !== k.Identifier || !relations.holdsNothing(binding.name)) this.bind(binding.name, 'box', binding);
      }
      return;
    }
    if (name.kind === k.ObjectBindingPattern && role === 'item') {
      // `const { text } = item`: a read of text.
      for (const element of (name as Ast.ObjectBindingPattern).elements) {
        const binding = element as Ast.BindingElement;
        // `const { [key]: value } = item`: a read by that key.
        if (binding.propertyName?.kind === k.ComputedPropertyName && !binding.dotDotDotToken && binding.name?.kind === k.Identifier) {
          const step = this.keyOf((binding.propertyName as Ast.ComputedPropertyName).expression);
          if (!step) return this.fail(binding, 'it takes the item apart by a key the compiler cannot tell', 'key');
          reads.push({ path: [step], at: binding });
          continue;
        }
        // `const { id, ...rest } = item`: a copy of the item's other fields, read as the item is.
        if (binding.dotDotDotToken && binding.name) {
          this.bind(binding.name, 'item', binding);
          continue;
        }
        const property = binding.propertyName ?? binding.name;
        if (!property || binding.dotDotDotToken || binding.initializer || binding.name?.kind !== k.Identifier ||
            (property.kind !== k.Identifier && property.kind !== k.StringLiteral)) return this.fail(binding, 'it takes the item apart');
        reads.push({ path: [{ names: [(property as Ast.Identifier | Ast.StringLiteral).text] }], at: binding });
      }
      return;
    }
    this.fail(at, 'it takes the value apart');
  }

  /** A value made right there that holds no object of its own: a literal of such values, a function that returns none. */
  protected inert(node: Ast.Node, depth = 0): boolean {
    const { k, relations } = this;
    node = this.skipOuter(node);
    if (depth > 4) return false;
    if (relations.holdsNothing(node)) return true;
    if (this.isFunction(node)) return this.returnsIn(node).every((each) => relations.holdsNothing(each));
    if (node.kind === k.ArrayLiteralExpression) return (node as Ast.ArrayLiteralExpression).elements.every((each) => each.kind !== k.SpreadElement && this.inert(each, depth + 1));
    if (node.kind === k.ObjectLiteralExpression) {
      return (node as Ast.ObjectLiteralExpression).properties.every((property) => property.kind === k.PropertyAssignment && this.inert((property as Ast.PropertyAssignment).initializer, depth + 1));
    }
    return false;
  }

  /** The other elements of a list literal the data is put in: values beside it, checked when the walk is done. */
  protected besideIn(literal: Ast.ArrayLiteralExpression, own: Ast.Node): void {
    const { putIn } = this;
    for (const element of literal.elements) {
      if (element !== own) putIn.push(element);
    }
  }

  /** A container another value holds in a literal this function makes (`const box = [kept]`, `{ kept }`): by its name. */
  protected capturedIn(literal: Ast.Node): Ast.Identifier | undefined {
    const { k, fn, relations, flow } = this;
    const values = literal.kind === k.ArrayLiteralExpression ? (literal as Ast.ArrayLiteralExpression).elements
      : (literal as Ast.ObjectLiteralExpression).properties.map((property) => property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined);
    for (const value of values) {
      const node = value && this.skipOuter(value.kind === k.SpreadElement ? (value as Ast.SpreadElement).expression : value);
      if (node?.kind !== k.Identifier || relations.holdsNothing(node)) continue;
      const index = relations.keyParameter(fn, node);
      if ((index !== undefined && index !== flow.index) || !this.declaredInside(node as Ast.Identifier)) return node as Ast.Identifier;
    }
    return undefined;
  }

  /** Where an item or a container of items is put into `target` (`out.push(item)`): a container this function makes. */
  protected into(target: Ast.Node, at: Ast.Node, depth = 0): void {
    const { k, relations, seen, callbacks } = this;
    const node = this.skipOuter(target);
    if (depth > DEPTH) return this.fail(at, 'it puts it into a container too deep to follow');
    // (`[...items].fill(item)`: a list made right there.)
    if (this.fresh(node)) return this.push(node, 'box');
    if (node.kind === k.Identifier) {
      // A container already followed (the accumulator of `reduce`, started as a new container).
      if (seen.has(`${this.key(node)}:box`)) return;
      // The accumulator of a built-in `reduce` over another list (`keys.reduce((out, key) => ..., {})`), started as a new
      // container: followed from here.
      const reducer = this.accumulatorOf(node as Ast.Identifier);
      if (reducer) {
        callbacks.set(reducer.callback, { call: reducer.call, method: 'reduce' });
        return this.bind(reducer.callback.parameters[0]!.name, 'box', reducer.callback.parameters[0]!);
      }
      const declaration = this.declarationIn(node as Ast.Identifier);
      if (!declaration) return this.intoVariable(node as Ast.Identifier, at, depth);
      const initializer = declaration.initializer && this.skipOuter(declaration.initializer);
      if (!initializer) return this.fail(at, `it puts it into "${(node as Ast.Identifier).text}"`);
      // `const bucket = out.get(key)`: what `out` holds.
      if (!this.fresh(initializer)) return this.into(initializer, at, depth + 1);
      return this.bind(declaration.name, 'box', declaration);
    }
    // `this.kept = item`: into the object the function is called on, or the `this` a callback is given.
    if (node.kind === k.ThisKeyword) return this.fail(at, 'it puts it into "this", an object the call does not make', 'escape', { store: 'this' });
    // Into a part of a literal this function makes (`box[0].push(item)`, `box.kept.push(item)`): a container another value
    // holds there is that value's.
    if (node.kind === k.ElementAccessExpression || node.kind === k.PropertyAccessExpression) {
      const root = this.rootName(node);
      const declaration = root && this.declarationIn(root);
      const literal = declaration?.initializer && this.skipOuter(declaration.initializer);
      if (literal && (literal.kind === k.ArrayLiteralExpression || literal.kind === k.ObjectLiteralExpression)) {
        const captured = this.capturedIn(literal);
        if (captured) return this.escapeInto(captured, at);
        return this.into(root!, at, depth + 1);
      }
      let base: Ast.Node = node;
      while (base.kind === k.ElementAccessExpression || base.kind === k.PropertyAccessExpression) base = this.skipOuter((base as Ast.PropertyAccessExpression).expression);
      if (base.kind === k.ThisKeyword) return this.fail(at, 'it puts it into a part of "this", an object the call does not make', 'escape', { store: 'this' });
    }
    if (node.kind === k.ElementAccessExpression) return this.into((node as Ast.ElementAccessExpression).expression, at, depth + 1);
    if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.QuestionQuestionEqualsToken) {
      return this.into((node as Ast.BinaryExpression).left, at, depth + 1);
    }
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const builtin = relations.builtin(call);
      if (builtin?.receiver && BOX_RESULTS.has(builtin.name)) return this.into(builtin.receiver, at, depth + 1);
    }
    // (`row.parent.children.push(row)`, `options.into.push(row)`: a container reached through another value.)
    const root = this.rootName(node);
    if (root && !this.declaredInside(root)) return this.escapeInto(root, at);
    this.fail(at, 'it puts it into a value this function does not make');
  }

  /** The variable or parameter of this function a name is, declared as one name (`let x`, `(x) =>`), not a part of a pattern. */
  protected ownBinding(name: Ast.Identifier): Ast.VariableDeclaration | Ast.ParameterDeclaration | undefined {
    const { k, fn, relations } = this;
    for (const use of [name, ...relations.uses(name)]) {
      const parent = use.parent;
      if ((parent?.kind !== k.VariableDeclaration && parent?.kind !== k.Parameter) || (parent as Ast.VariableDeclaration).name !== use) continue;
      for (let up: Ast.Node | undefined = parent; up; up = up.parent) if (up === fn) return parent as Ast.VariableDeclaration | Ast.ParameterDeclaration;
    }
    return undefined;
  }

  /**
   * An item or a container assigned to a name (`x = items[0]`, `for (x of items)`): every use of that variable may be it, as
   * may what else the variable is given, which is a value beside the data.
   */
  protected assign(name: Ast.Identifier, role: Role, at: Ast.Node): void {
    if (!this.declaredInside(name)) {
      return this.fail(at, `it stores it in "${name.text}", which is declared outside the function`, 'escape', { store: name.text });
    }
    const declared = this.ownBinding(name);
    if (!declared) return this.fail(at, 'it is assigned to a part of a pattern');
    if (declared.kind === this.k.Parameter) this.putIn.push(declared.name!);
    else if (declared.initializer) this.putIn.push(declared.initializer);
    this.bind(declared.name!, role, declared);
  }

  /** What an assignment pattern takes of a list or a container (`[a, b] = items`, `[all[0], all[1]] = [all[1], all[0]]`). */
  protected assignParts(pattern: Ast.ArrayLiteralExpression, role: Role, at: Ast.Node): void {
    const { k } = this;
    for (const element of pattern.elements) {
      if (element.kind === k.OmittedExpression) continue;
      const rest = element.kind === k.SpreadElement;
      let target = this.skipOuter(rest ? (element as Ast.SpreadElement).expression : element);
      if (target.kind === k.BinaryExpression && (target as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken) {
        this.putIn.push((target as Ast.BinaryExpression).right);
        target = this.skipOuter((target as Ast.BinaryExpression).left);
      }
      if (target.kind === k.Identifier) this.assign(target as Ast.Identifier, role === 'list' && !rest ? 'item' : role, at);
      else if (target.kind === k.ElementAccessExpression || target.kind === k.PropertyAccessExpression) this.into((target as Ast.ElementAccessExpression).expression, at);
      else this.fail(at, 'it takes the value apart');
    }
  }

  /** `into` for a variable that can be assigned (`let out = []`): into each container it is given. */
  private intoVariable(name: Ast.Identifier, at: Ast.Node, depth: number): void {
    const { k, relations } = this;
    const declared = this.ownBinding(name);
    if (declared?.kind !== k.VariableDeclaration) return this.escapeInto(name, at);
    this.bind(declared.name!, 'box', declared);
    const values: (Ast.Node | undefined)[] = [declared.initializer];
    for (const use of relations.uses(declared.name as Ast.Identifier)) {
      const parent = use.parent;
      if (parent?.kind === k.ForOfStatement && (parent as Ast.ForOfStatement).initializer === use) return this.fail(at, `it puts it into "${name.text}"`);
      if (parent?.kind === k.BinaryExpression && this.written(use)) values.push((parent as Ast.BinaryExpression).right);
    }
    for (const value of values) if (value && !this.fresh(value) && !relations.holdsNothing(value)) this.into(value, at, depth + 1);
  }

  /**
   * Data put into a container this function does not make, by the name it is reached by: a parameter (what the caller
   * passes there), a binding outside the function (module state, a variable of an enclosing function), or one of this
   * function that can hold another container (a `let`, a parameter's part), which the walk does not follow.
   */
  protected escapeInto(name: Ast.Identifier, at: Ast.Node): void {
    const { fn, relations, flow } = this;
    const index = relations.keyParameter(fn, name);
    // (Into the data itself, `items.push(item)`: a write of the data, not followed.)
    if (index === flow.index) return this.fail(at, `it puts it into "${name.text}", the data it is given`);
    if (index !== undefined) return this.fail(at, `it puts it into "${name.text}", a container the caller passes`, 'escape', { parameter: index });
    if (!this.declaredInside(name)) return this.fail(at, `it puts it into "${name.text}", which is declared outside the function`, 'escape', { store: name.text });
    this.fail(at, `it puts it into "${name.text}", which this function does not make`);
  }

  /** The name a chain of property and element reads starts at (`a.b[c].d` is `a`). */
  protected rootName(node: Ast.Node): Ast.Identifier | undefined {
    const { k } = this;
    node = this.skipOuter(node);
    if (node.kind === k.Identifier) return node as Ast.Identifier;
    if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      return this.rootName((node as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).expression);
    }
    return undefined;
  }

  /** Whether a name is declared in this function (a parameter, a variable, a binding of a pattern), by its own declaration. */
  protected declaredInside(name: Ast.Identifier): boolean {
    const { k, fn, relations } = this;
    for (const use of [name, ...relations.uses(name)]) {
      const parent = use.parent;
      const declares = parent && (parent.kind === k.VariableDeclaration || parent.kind === k.Parameter || parent.kind === k.BindingElement ||
        parent.kind === k.FunctionDeclaration || parent.kind === k.ClassDeclaration) && (parent as Ast.VariableDeclaration).name === use;
      if (!declares) continue;
      for (let up: Ast.Node | undefined = parent; up; up = up.parent) if (up === fn) return true;
      return false;
    }
    // (No declaration in the file: an import, a global.)
    return false;
  }

  /**
   * The nearest function around `name` when it is a function written as the first argument of a built-in `reduce` whose
   * second is a new container, and `name` is its first parameter (the accumulator).
   */
  protected accumulatorOf(name: Ast.Identifier): { callback: Ast.ArrowFunction | Ast.FunctionExpression; call: Ast.CallExpression } | undefined {
    const { k, fn, relations } = this;
    let owner: Ast.Node | undefined = name.parent;
    while (owner && !this.isFunction(owner) && owner !== fn) owner = owner.parent;
    if (!owner || owner === fn) return undefined;
    const callback = owner as Ast.ArrowFunction | Ast.FunctionExpression;
    const first = callback.parameters[0];
    if (first?.name.kind !== k.Identifier || (first.name as Ast.Identifier).text !== name.text) return undefined;
    const call = callback.parent;
    if (call?.kind !== k.CallExpression || (call as Ast.CallExpression).arguments[0] !== callback) return undefined;
    const builtin = relations.builtin(call as Ast.CallExpression);
    const start = (call as Ast.CallExpression).arguments[1];
    if ((builtin?.name !== 'reduce' && builtin?.name !== 'reduceRight') || !start || !this.fresh(this.skipOuter(start))) return undefined;
    return { callback, call: call as Ast.CallExpression };
  }

  /**
   * The arguments of an item callback gathered by a rest parameter from position `from` (`(...params) => params[0]`): by
   * a literal index, an item below `count`, the index the method gives after them (no object), the list after that.
   */
  protected restArguments(parameter: Ast.ParameterDeclaration, from: number, count: number): void {
    const { k, relations } = this;
    const apart = 'it takes apart the arguments of the callback';
    // `(...[x]) => x.text`: each element at its position.
    if (parameter.name.kind === k.ArrayBindingPattern) {
      for (const [index, element] of (parameter.name as Ast.ArrayBindingPattern).elements.entries()) {
        if (element.kind !== k.BindingElement) continue;
        const binding = element as Ast.BindingElement;
        if (!binding.name) continue;
        if (binding.dotDotDotToken || binding.initializer) return this.fail(binding, apart, 'unfollowed');
        if (from + index < count) this.bind(binding.name, 'item', binding);
        else if (from + index > count) this.bind(binding.name, 'list', binding);
      }
      return;
    }
    if (parameter.name.kind !== k.Identifier) return this.fail(parameter, apart, 'unfollowed');
    for (const use of relations.uses(parameter.name as Ast.Identifier)) {
      const parent = use.parent;
      if (parent?.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).expression === use && (parent as Ast.PropertyAccessExpression).name.text === 'length') continue;
      const names = parent?.kind === k.ElementAccessExpression && (parent as Ast.ElementAccessExpression).expression === use && !this.written(parent)
        ? relations.literalNames((parent as Ast.ElementAccessExpression).argumentExpression) : undefined;
      if (names?.length !== 1 || !/^\d+$/.test(names[0]!)) {
        this.fail(use, apart, 'unfollowed');
        continue;
      }
      const at = from + Number(names[0]);
      if (at < count) this.push(parent!, 'item');
      else if (at > count) this.push(parent!, 'list');
    }
  }

  /** A `const` of this function, by a name of it. */
  protected declarationIn(name: Ast.Identifier): Ast.VariableDeclaration | undefined {
    const { k, fn, relations } = this;
    for (const use of [name, ...relations.uses(name)]) {
      const parent = use.parent;
      if (parent?.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).name === use) {
        // (`const` only: a `let` can be assigned another container.)
        if (!relations.isConst(use)) return undefined;
        for (let up: Ast.Node | undefined = parent; up; up = up.parent) if (up === fn) return parent as Ast.VariableDeclaration;
        return undefined;
      }
    }
    return undefined;
  }

  /** A container made right there, empty or of literals: `[]`, `{}`, `new Map()`, `new Set()`. */
  protected fresh(node: Ast.Node): boolean {
    const { k, relations } = this;
    node = this.skipOuter(node);
    if (node.kind === k.ArrayLiteralExpression || node.kind === k.ObjectLiteralExpression) return true;
    if (node.kind === k.NewExpression) {
      const builtin = relations.builtin(node as Ast.NewExpression);
      return (builtin?.name === 'Map' || builtin?.name === 'Set') && !(node as Ast.NewExpression).arguments?.length;
    }
    return false;
  }

  /** A key of a read: literal names, or a parameter the function is given. */
  protected keyOf(expression: Ast.Node): EffectKey | undefined {
    const { k, fn, relations } = this;
    const names = relations.literalNames(expression);
    if (names) return { names };
    const index = relations.keyParameter(fn, expression);
    if (index !== undefined) return { parameter: index };
    const listed = this.eachKey(expression);
    if (listed !== undefined) return { parameter: listed, each: true };
    // `item[pick()]`: what the function the caller passes as `pick` returns.
    const node = this.skipOuter(expression);
    if (node.kind === k.CallExpression && !(node as Ast.CallExpression).arguments.length) {
      const called = relations.keyParameter(fn, (node as Ast.CallExpression).expression);
      if (called !== undefined) return { returned: called };
    }
    return undefined;
  }

  /**
   * The key a call of another generic function gives its parameter `index`: what the call passes there, or, left out or
   * passed `undefined`, that function's default for it (`pick(xs)` of `key: K = 'text'`).
   */
  protected keyAt(call: Ast.CallExpression, index: number, callee: Effects, depth = 0): EffectKey | undefined {
    const { k } = this;
    const given = call.arguments[index];
    const passed = given && this.skipOuter(given);
    if (passed && !(passed.kind === k.Identifier && (passed as Ast.Identifier).text === 'undefined')) return this.keyOf(given!);
    const fallback = callee.defaults?.[index];
    if (!fallback || !('parameter' in fallback)) return fallback;
    return depth < 4 ? this.keyAt(call, fallback.parameter, callee, depth + 1) : undefined;
  }

  /**
   * The parameter that is a list of keys `expression` is one of (`keys.map((key) => item[key])`, `for (const key of
   * keys)`): a name an item callback of that list takes first, or a loop over it declares.
   */
  protected eachKey(expression: Ast.Node): number | undefined {
    const { k, fn, relations } = this;
    const node = this.skipOuter(expression);
    if (node.kind !== k.Identifier) return undefined;
    const text = (node as Ast.Identifier).text;
    for (let up: Ast.Node | undefined = node.parent; up && up !== fn; up = up.parent) {
      let list: Ast.Node | undefined;
      let declared: Ast.Node | undefined;
      if (this.isFunction(up)) {
        const first = (up as Ast.ArrowFunction).parameters[0];
        if (first?.name.kind !== k.Identifier || (first.name as Ast.Identifier).text !== text) continue;
        declared = first.name;
        const call = up.parent;
        const builtin = call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments[0] === up ? relations.builtin(call as Ast.CallExpression) : undefined;
        if (builtin && ITEM_CALLBACKS.has(builtin.name)) list = builtin.receiver;
      } else if (up.kind === k.ForOfStatement) {
        const declaration = (up as Ast.ForOfStatement).initializer.kind === k.VariableDeclarationList
          ? ((up as Ast.ForOfStatement).initializer as Ast.VariableDeclarationList).declarations[0] : undefined;
        if (declaration?.name.kind !== k.Identifier || (declaration.name as Ast.Identifier).text !== text) continue;
        declared = declaration.name;
        list = (up as Ast.ForOfStatement).expression;
      } else continue;
      // (That name, not another of the same text in between, and never assigned.)
      if (!relations.uses(declared as Ast.Identifier).includes(node) || relations.uses(declared as Ast.Identifier).some((use) => this.written(use))) return undefined;
      return list ? relations.keyList(fn, list) : undefined;
    }
    return undefined;
  }

  /** Whether `node` is what an assignment or `++` writes. */
  protected written(node: Ast.Node): boolean {
    const { k } = this;
    const parent = node.parent;
    if (!parent) return false;
    if (parent.kind === k.BinaryExpression) {
      const binary = parent as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      return binary.left === node && operator >= k.FirstAssignment && operator <= k.LastAssignment;
    }
    if (parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression) {
      const operator = (parent as Ast.PrefixUnaryExpression).operator;
      return operator === k.PlusPlusToken || operator === k.MinusMinusToken;
    }
    return parent.kind === k.DeleteExpression;
  }

  /** The function a node is in, nearest first. */
  protected functionOf(node: Ast.Node): Ast.Node | undefined {
    const { k } = this;
    for (let up = node.parent; up; up = up.parent) {
      if (this.isFunction(up) || up.kind === k.FunctionDeclaration || up.kind === k.MethodDeclaration ||
          up.kind === k.GetAccessor || up.kind === k.SetAccessor || up.kind === k.Constructor) return up;
    }
    return undefined;
  }

  /** A value returned: from this function, what it gives back; from a followed callback, what its call makes of it. */
  protected returned(use: Ast.Node, role: Role) {
    const { k, fn, relations, transfers, callbacks, putIn, transferRoles } = this;
    const owner = this.functionOf(use);
    if (owner === fn) {
      transfers.push(use);
      transferRoles.add(role);
      return;
    }
    // A getter or a method of an object literal returning the data (`{ get row() { return item; } }.row`): not followed.
    if (owner && (owner.kind === k.GetAccessor || owner.kind === k.MethodDeclaration) && owner.parent?.kind === k.ObjectLiteralExpression) {
      return this.fail(use, 'it returns it from a getter or a method of an object it makes', 'unfollowed');
    }
    let callback = owner && callbacks.get(owner);
    // A function written as the callback of a built-in `map` or `flatMap` over another list (`chunks.map((_, i) =>
    // items.slice(...))`): its call holds what it returns.
    // (`Array.from(edges, (edge) => edge.node)`.)
    if (!callback && owner?.parent?.kind === k.CallExpression && this.flow.starts && (owner.parent as Ast.CallExpression).arguments[1] === owner && relations.builtin(owner.parent as Ast.CallExpression)?.name === 'Array.from') {
      callbacks.set(owner, callback = { call: owner.parent as Ast.CallExpression, method: 'map' });
    }
    if (!callback && owner && this.isFunction(owner) && owner.parent?.kind === k.CallExpression && (owner.parent as Ast.CallExpression).arguments[0] === owner) {
      const method = relations.builtin(owner.parent as Ast.CallExpression)?.name;
      if (method === 'map' || method === 'flatMap') callbacks.set(owner, callback = { call: owner.parent as Ast.CallExpression, method });
      // (Over a list of structures the data is taken out of, `edges.filter((edge) => edge.node)`, and `edges.reduce(...)`,
      // whose accumulator starts as what it is given and is what the call gives.)
      else if (method !== undefined && this.flow.starts && (ITEM_CALLBACKS.has(method) || method === 'reduce' || method === 'reduceRight')) {
        callbacks.set(owner, callback = { call: owner.parent as Ast.CallExpression, method: method === 'reduceRight' ? 'reduce' : method });
        const start = (owner.parent as Ast.CallExpression).arguments[1];
        if (method.startsWith('reduce') && start) putIn.push(start);
      }
    }
    if (!callback) return this.fail(use, 'it is returned from a function the compiler does not follow');
    if (callback.method === 'map' || callback.method === 'flatMap' || callback.method === 'reduce') {
      const one = callback.method === 'reduce' && role === 'item';
      this.push(callback.call, one ? 'item' : role === 'item' ? 'list' : 'box');
      // (Every other value the callback returns is in the result too.)
      putIn.push(...this.returnsIn(owner!));
      return;
    }
    // (`filter`, `find`, `some`, `sort`: what the callback returns is tested or compared, not kept.)
  }

  /** The functions a callback argument can be: written there, a `const` of this function holding one, either of a conditional. */
  protected callbackFns(arg: Ast.Node | undefined, depth = 0): (Ast.ArrowFunction | Ast.FunctionExpression)[] | undefined {
    const { k } = this;
    const node = arg && this.skipOuter(arg);
    if (!node || depth > 4) return undefined;
    if (this.isFunction(node)) return [node];
    if (node.kind === k.ConditionalExpression) {
      const whenTrue = this.callbackFns((node as Ast.ConditionalExpression).whenTrue, depth + 1);
      const whenFalse = this.callbackFns((node as Ast.ConditionalExpression).whenFalse, depth + 1);
      return whenTrue && whenFalse ? [...whenTrue, ...whenFalse] : undefined;
    }
    if (node.kind === k.Identifier) {
      const declaration = this.declarationIn(node as Ast.Identifier);
      return declaration?.initializer ? this.callbackFns(declaration.initializer, depth + 1) : undefined;
    }
    return undefined;
  }

  /** The values a function returns: its expression body, or what each `return` in it (not in a function inside it) returns. */
  protected returnsIn(owner: Ast.Node): Ast.Node[] {
    const { k } = this;
    const body = (owner as Ast.ArrowFunction).body;
    if (!body) return [];
    if (body.kind !== k.Block) return [body];
    const out: Ast.Node[] = [];
    const walk = (node: Ast.Node) => {
      if (node.kind === k.ReturnStatement) {
        const expression = (node as Ast.ReturnStatement).expression;
        if (expression) out.push(expression);
        return;
      }
      if (this.isFunction(node) || node.kind === k.FunctionDeclaration || node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) return;
      node.forEachChild(walk);
    };
    body.forEachChild(walk);
    return out;
  }

  /** `key in item`, `Object.hasOwn(item, key)`: the field the key names is read, as its presence. */
  protected presence(keyNode: Ast.Node, at: Ast.Node): void {
    const { reads } = this;
    const step = this.keyOf(keyNode);
    if (!step) return this.fail(at, 'it tests whether the item has a field by a key the compiler cannot tell', 'key');
    reads.push({ path: [step], at });
  }

  /** A read starting at `access`, followed through more literal reads below it (`item[key].author.name`). */
  protected read(first: EffectKey, access: Ast.Node) {
    const { k, reads, seen } = this;
    const path: EffectKey[] = [first];
    let node = access;
    for (;;) {
      let up = node;
      while (up.parent && this.isWrapper(up.parent)) up = up.parent;
      const parent = up.parent;
      if (parent?.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).expression === up && !this.called(parent)) {
        path.push({ names: [(parent as Ast.PropertyAccessExpression).name.text] });
        node = parent;
        continue;
      }
      if (parent?.kind === k.ElementAccessExpression && (parent as Ast.ElementAccessExpression).expression === up) {
        const next = this.keyOf((parent as Ast.ElementAccessExpression).argumentExpression);
        if (!next) break;
        path.push(next);
        node = parent;
        continue;
      }
      break;
    }
    if (this.written(node)) return this.fail(node, 'it writes a field of the item');
    if (this.called(node)) return this.fail(node, 'it calls a method of the item');
    reads.push({ path, at: node });
    // (What it reads is a field that holds no object, or the call is refused where it binds the keys: a value to put anywhere.)
    seen.add(`${this.key(node)}:read`);
  }

  protected called(node: Ast.Node): boolean {
    const { k } = this;
    return node.parent?.kind === k.CallExpression && (node.parent as Ast.CallExpression).expression === node;
  }
}
