/**
 * What a function of the project does with data it is given at a position of one of its type parameters
 * (`pluck<T, K extends keyof T>(items: readonly T[], key: K)`): the fields it reads of each item, by keys that are
 * literals or other parameters of it, where an item reaches what it returns, and every use the walk cannot account
 * for. The signature only proposes these flows; the body confirms each one (a `T` can be stored, swapped or widened
 * without a cast). The summary is symbolic: a key that is a parameter stays one, so each call binds its own.
 *
 * The analyzer supplies what needs the checker (`Relations`): references, which built-in a call runs (only on
 * evidence from the standard library's declarations), and the summaries of the project functions the body calls.
 * Nothing here asks the checker, so the checker sites stay in analyze.ts (see SOUNDNESS.md).
 */
import type { Ast } from './backend.ts';

/** Where the data enters: parameter `index`, as the value itself or as the items of a list. */
export interface Flow {
  readonly index: number;
  readonly items: boolean;
}

/** One step of a read: the literal names it can be, or the key a parameter of the function is given. */
export type EffectKey = { readonly names: readonly string[] } | { readonly parameter: number };

export interface EffectRead {
  /** The keys read one below the other: `item[key].name` is `[{ parameter: 1 }, { names: ['name'] }]`. */
  readonly path: readonly EffectKey[];
  readonly at: Ast.Node;
}

export interface Unresolved {
  readonly at: Ast.Node;
  readonly why: string;
}

export interface Effects {
  readonly reads: readonly EffectRead[];
  /** Where an item, or a container the function made that holds items, reaches what it returns. */
  readonly transfers: readonly Ast.Node[];
  readonly unresolved: readonly Unresolved[];
}

/** A call the analyzer recognized as a built-in's, by declarations in the standard library. */
export interface Builtin {
  /** The method's name (`map`, `push`), or the function's (`Array.from`, `Boolean`, `Object.values`). */
  readonly name: string;
  /** A method's receiver. */
  readonly receiver?: Ast.Node;
}

export interface Relations {
  readonly kind: typeof Ast.SyntaxKind;
  /** The references to a binding, in its own file. */
  uses(name: Ast.Identifier): readonly Ast.Node[];
  /** The parameter of the function a key expression is, when it is one the function never assigns. */
  keyParameter(fn: GenericFn, key: Ast.Node): number | undefined;
  /** The names a key expression can be by its type (a string literal, a union of them). */
  literalNames(key: Ast.Node): readonly string[] | undefined;
  /** The built-in a call or `new` runs, on evidence from the standard library's declarations. */
  builtin(call: Ast.CallExpression | Ast.NewExpression): Builtin | undefined;
  /** Whether a name is declared `const` (or `using`). */
  isConst(name: Ast.Node): boolean;
  /** Whether an identifier names the built-in function `name` (`Boolean` passed to `filter`). */
  builtinValue(node: Ast.Node, name: string): boolean;
  /** What a project function the body calls does with its argument at `index` (undefined: not followed). */
  callee(call: Ast.CallExpression, index: number, items: boolean): Effects | undefined;
}

export type GenericFn = Ast.FunctionDeclaration | Ast.FunctionExpression | Ast.ArrowFunction | Ast.MethodDeclaration;

/**
 * What a value in the body is: one item, a list of items, a container the function made with items somewhere in it,
 * a list's `entries()`, or one `[index, item]` entry of them.
 */
type Role = 'item' | 'list' | 'box' | 'pairs' | 'pair';

/** Methods of a list that hand each item to their callback's first parameter. */
const ITEM_CALLBACKS = new Set(['forEach', 'map', 'flatMap', 'filter', 'find', 'findLast', 'findIndex', 'findLastIndex', 'some', 'every', 'sort', 'toSorted']);
/** Methods of a list whose result is a list of its items. */
const LIST_RESULTS = new Set(['filter', 'slice', 'concat', 'toSorted', 'toReversed', 'sort', 'reverse', 'values']);
/** Methods of a list whose result is one of its items. */
const ITEM_RESULTS = new Set(['find', 'findLast', 'at']);
/** Methods of a list that read no item. */
const NO_ITEM = new Set(['some', 'every', 'findIndex', 'findLastIndex', 'forEach', 'keys', 'indexOf', 'lastIndexOf', 'includes', 'join']);
/** Methods that put their arguments into the container they are called on. */
const FILLERS = new Set(['push', 'unshift', 'set', 'add']);
/** Methods of a container whose result holds what it holds. */
const BOX_RESULTS = new Set(['get', 'at', 'values', 'entries', 'keys', 'find', 'findLast', 'filter', 'slice', 'concat', 'flat']);
/** Methods of a container that hand nothing it holds on. */
const BOX_QUIET = new Set(['has', 'delete', 'clear', 'includes', 'indexOf']);
/** Built-ins that make a container of what their first argument iterates. */
const CONTAINER_OF = new Set(['Array.from', 'Set', 'Map', 'Object.values', 'Object.entries']);
const DEPTH = 6;

export function checkBody(fn: GenericFn, relations: Relations, flow: Flow): Effects {
  const k = relations.kind;
  const reads: EffectRead[] = [];
  const transfers: Ast.Node[] = [];
  const unresolved: Unresolved[] = [];
  const parameter = fn.parameters[flow.index];
  if (!fn.body || !parameter || parameter.name.kind !== k.Identifier || parameter.dotDotDotToken) {
    return { reads, transfers, unresolved: [{ at: parameter ?? fn, why: 'the parameter is not one name' }] };
  }
  const seen = new Set<string>();
  // Callbacks of built-in list methods whose parameters are followed, and the call whose result their return makes.
  const callbacks = new Map<Ast.Node, { call: Ast.CallExpression; method: string }>();
  const work: { node: Ast.Node; role: Role }[] = [];
  const key = (node: Ast.Node) => `${node.pos}:${node.end}:${node.kind}`;
  const push = (node: Ast.Node, role: Role) => {
    const id = `${key(node)}:${role}`;
    if (seen.has(id)) return;
    seen.add(id);
    work.push({ node, role });
  };
  const fail = (at: Ast.Node, why: string): void => {
    unresolved.push({ at, why });
  };
  const isWrapper = (node: Ast.Node) => node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression ||
    node.kind === k.AsExpression || node.kind === k.SatisfiesExpression || node.kind === k.TypeAssertionExpression;
  const skipOuter = (node: Ast.Node): Ast.Node => (isWrapper(node) ? skipOuter((node as Ast.ParenthesizedExpression).expression) : node);
  const isFunction = (node: Ast.Node): node is Ast.ArrowFunction | Ast.FunctionExpression =>
    node.kind === k.ArrowFunction || node.kind === k.FunctionExpression;
  /** The binding a name declares: its uses get the role. A pattern is taken apart; anything else is not followed. */
  const bind = (name: Ast.BindingName, role: Role, at: Ast.Node) => {
    if (name.kind === k.Identifier) {
      for (const use of relations.uses(name as Ast.Identifier)) push(use, role);
      return;
    }
    if (name.kind === k.ArrayBindingPattern && (role === 'list' || role === 'pair')) {
      for (const [index, element] of (name as Ast.ArrayBindingPattern).elements.entries()) {
        if (element.kind !== k.BindingElement) continue;
        const binding = element as Ast.BindingElement;
        if (binding.initializer || !binding.name) return fail(binding, 'a default stands in for an item');
        // `const [first, ...rest] = items`; `for (const [index, item] of items.entries())`.
        if (role === 'pair') {
          if (index === 1 && !binding.dotDotDotToken) bind(binding.name, 'item', binding);
          else if (index > 1 || binding.dotDotDotToken) return fail(binding, 'it takes apart an entry of the list');
        } else bind(binding.name, binding.dotDotDotToken ? 'list' : 'item', binding);
      }
      return;
    }
    if (name.kind === k.ObjectBindingPattern && role === 'item') {
      // `const { text } = item`: a read of text.
      for (const element of (name as Ast.ObjectBindingPattern).elements) {
        const binding = element as Ast.BindingElement;
        const property = binding.propertyName ?? binding.name;
        if (!property || binding.dotDotDotToken || binding.initializer || binding.name?.kind !== k.Identifier ||
            (property.kind !== k.Identifier && property.kind !== k.StringLiteral)) return fail(binding, 'it takes the item apart');
        reads.push({ path: [{ names: [(property as Ast.Identifier | Ast.StringLiteral).text] }], at: binding });
      }
      return;
    }
    fail(at, 'it takes the value apart');
  };
  /** Where an item or a container of items is put into `target` (`out.push(item)`): a container this function makes. */
  const into = (target: Ast.Node, at: Ast.Node, depth = 0): void => {
    const node = skipOuter(target);
    if (depth > DEPTH) return fail(at, 'it puts it into a container too deep to follow');
    if (node.kind === k.Identifier) {
      const declaration = declarationIn(node as Ast.Identifier);
      if (!declaration) return fail(at, `it puts it into "${(node as Ast.Identifier).text}", which this function does not make`);
      const initializer = declaration.initializer && skipOuter(declaration.initializer);
      if (!initializer) return fail(at, `it puts it into "${(node as Ast.Identifier).text}"`);
      // `const bucket = out.get(key)`: what `out` holds.
      if (!fresh(initializer)) return into(initializer, at, depth + 1);
      return bind(declaration.name, 'box', declaration);
    }
    if (node.kind === k.ElementAccessExpression) return into((node as Ast.ElementAccessExpression).expression, at, depth + 1);
    if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.QuestionQuestionEqualsToken) {
      return into((node as Ast.BinaryExpression).left, at, depth + 1);
    }
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const builtin = relations.builtin(call);
      if (builtin?.receiver && BOX_RESULTS.has(builtin.name)) return into(builtin.receiver, at, depth + 1);
    }
    fail(at, 'it puts it into a value this function does not make');
  };
  /** A `const` of this function, by a name of it. */
  const declarationIn = (name: Ast.Identifier): Ast.VariableDeclaration | undefined => {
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
  };
  /** A container made right there, empty or of literals: `[]`, `{}`, `new Map()`, `new Set()`. */
  const fresh = (node: Ast.Node): boolean => {
    if (node.kind === k.ArrayLiteralExpression || node.kind === k.ObjectLiteralExpression) return true;
    if (node.kind === k.NewExpression) {
      const builtin = relations.builtin(node as Ast.NewExpression);
      return (builtin?.name === 'Map' || builtin?.name === 'Set') && !(node as Ast.NewExpression).arguments?.length;
    }
    return false;
  };
  /** A key of a read: literal names, or a parameter the function is given. */
  const keyOf = (expression: Ast.Node): EffectKey | undefined => {
    const names = relations.literalNames(expression);
    if (names) return { names };
    const index = relations.keyParameter(fn, expression);
    return index === undefined ? undefined : { parameter: index };
  };
  /** Whether `node` is what an assignment or `++` writes. */
  const written = (node: Ast.Node): boolean => {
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
  };
  /** The function a node is in, nearest first. */
  const functionOf = (node: Ast.Node): Ast.Node | undefined => {
    for (let up = node.parent; up; up = up.parent) {
      if (isFunction(up) || up.kind === k.FunctionDeclaration || up.kind === k.MethodDeclaration ||
          up.kind === k.GetAccessor || up.kind === k.SetAccessor || up.kind === k.Constructor) return up;
    }
    return undefined;
  };
  /** A value returned: from this function, what it gives back; from a followed callback, what its call makes of it. */
  const returned = (use: Ast.Node, role: Role) => {
    const owner = functionOf(use);
    if (owner === fn) {
      transfers.push(use);
      return;
    }
    const callback = owner && callbacks.get(owner);
    if (!callback) return fail(use, 'it is returned from a function the compiler does not follow');
    if (callback.method === 'map' || callback.method === 'flatMap') {
      push(callback.call, role === 'item' ? 'list' : 'box');
      return;
    }
    // (`filter`, `find`, `some`, `sort`: what the callback returns is tested or compared, not kept.)
  };
  /** A read starting at `access`, followed through more literal reads below it (`item[key].author.name`). */
  const read = (first: EffectKey, access: Ast.Node) => {
    const path: EffectKey[] = [first];
    let node = access;
    for (;;) {
      let up = node;
      while (up.parent && isWrapper(up.parent)) up = up.parent;
      const parent = up.parent;
      if (parent?.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).expression === up && !called(parent)) {
        path.push({ names: [(parent as Ast.PropertyAccessExpression).name.text] });
        node = parent;
        continue;
      }
      if (parent?.kind === k.ElementAccessExpression && (parent as Ast.ElementAccessExpression).expression === up) {
        const next = keyOf((parent as Ast.ElementAccessExpression).argumentExpression);
        if (!next) break;
        path.push(next);
        node = parent;
        continue;
      }
      break;
    }
    if (written(node)) return fail(node, 'it writes a field of the item');
    if (called(node)) return fail(node, 'it calls a method of the item');
    reads.push({ path, at: node });
  };
  const called = (node: Ast.Node): boolean => node.parent?.kind === k.CallExpression && (node.parent as Ast.CallExpression).expression === node;

  /** A use of an item, a list or a container: what reads it, where it goes. */
  const visit = (node: Ast.Node, role: Role) => {
    let use = node;
    while (use.parent && isWrapper(use.parent)) use = use.parent;
    const parent = use.parent;
    if (!parent) return fail(use, 'it is used where the compiler cannot see');
    if (written(use)) return fail(use, 'it is assigned');
    switch (parent.kind) {
      case k.PropertyAccessExpression: {
        const access = parent as Ast.PropertyAccessExpression;
        if (access.expression !== use) break;
        const name = access.name.text;
        if (role === 'item') return read({ names: [name] }, access);
        if (!called(access)) {
          if (name === 'length' || name === 'size') return;
          break;
        }
        return method(access.parent as Ast.CallExpression, name, role);
      }
      case k.ElementAccessExpression: {
        const access = parent as Ast.ElementAccessExpression;
        if (access.expression !== use) break;
        if (role === 'item') {
          const step = keyOf(access.argumentExpression);
          if (!step) return fail(access, 'it reads the item by a key the compiler cannot tell');
          return read(step, access);
        }
        if (role === 'pair') {
          // `entry[1]` is the item, `entry[0]` its index.
          const names = relations.literalNames(access.argumentExpression);
          if (names?.length === 1 && names[0] === '0') return;
          if (names?.length === 1 && names[0] === '1') return push(access, 'item');
          break;
        }
        if (role === 'pairs') break;
        // `items[0]`, `out[key] = [item]`, `(out[key] ??= []).push(item)`.
        if (written(access)) {
          if (role !== 'box') return fail(access, 'it writes into the list');
          const operator = (access.parent as Ast.BinaryExpression).operatorToken?.kind;
          // (The value of `out[key] ??= []` is what `out` holds there.)
          if (operator === k.QuestionQuestionEqualsToken || operator === k.BarBarEqualsToken || operator === k.AmpersandAmpersandEqualsToken) push(access.parent!, 'box');
          return;
        }
        return push(access, role === 'list' ? 'item' : 'box');
      }
      case k.ReturnStatement:
        return returned(use, role);
      case k.ArrowFunction:
        if ((parent as Ast.ArrowFunction).body === use) return returned(use, role);
        break;
      case k.VariableDeclaration: {
        const declaration = parent as Ast.VariableDeclaration;
        if (declaration.initializer !== use) break;
        if (!relations.isConst(declaration.name)) return fail(use, 'it is kept in a variable that can be assigned');
        if (role === 'pairs' && declaration.name.kind !== k.Identifier) break;
        return bind(declaration.name, role, declaration);
      }
      case k.ForOfStatement: {
        const loop = parent as Ast.ForOfStatement;
        if (loop.expression !== use || role === 'item' || role === 'pair') break;
        const initializer = loop.initializer;
        if (initializer.kind !== k.VariableDeclarationList) return fail(use, 'its items are assigned to a variable declared elsewhere');
        const declared = (initializer as Ast.VariableDeclarationList).declarations[0];
        if (!declared) break;
        if (role === 'pairs' && declared.name.kind !== k.ArrayBindingPattern) break;
        return bind(declared.name, role === 'list' ? 'item' : role === 'pairs' ? 'pair' : 'box', declared);
      }
      case k.SpreadElement: {
        // `[...items]`: a new list of the same items.
        const literal = parent.parent;
        if (role === 'item' || role === 'pair' || literal?.kind !== k.ArrayLiteralExpression) break;
        return push(literal, role === 'list' ? 'list' : 'box');
      }
      case k.ArrayLiteralExpression:
        // `[item]`: a container of it, followed where it goes.
        return push(parent, 'box');
      case k.PropertyAssignment:
      case k.ShorthandPropertyAssignment:
        if (parent.parent?.kind === k.ObjectLiteralExpression) return push(parent.parent, 'box');
        break;
      case k.ConditionalExpression: {
        const conditional = parent as Ast.ConditionalExpression;
        if (conditional.condition === use) return;
        return push(conditional, role);
      }
      case k.BinaryExpression: {
        const binary = parent as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator === k.EqualsEqualsEqualsToken || operator === k.ExclamationEqualsEqualsToken ||
            operator === k.EqualsEqualsToken || operator === k.ExclamationEqualsToken) return;
        if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) {
          // (`a ?? make()`: the other side is a source too, which the caller's analysis does not see here.)
          if (operator === k.AmpersandAmpersandToken && binary.left === use) return;
          return push(binary, role);
        }
        if (operator === k.EqualsToken && binary.right === use) {
          const left = skipOuter(binary.left);
          if (left.kind === k.ElementAccessExpression || left.kind === k.PropertyAccessExpression) {
            into((left as Ast.ElementAccessExpression | Ast.PropertyAccessExpression).expression, use);
            return push(binary, role);
          }
        }
        break;
      }
      case k.PrefixUnaryExpression:
        if ((parent as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) return;
        break;
      case k.TypeOfExpression:
      case k.VoidExpression:
      case k.ExpressionStatement:
        return;
      case k.IfStatement:
      case k.WhileStatement:
      case k.DoStatement:
        if ((parent as Ast.IfStatement).expression === use) return;
        break;
      case k.CallExpression:
      case k.NewExpression:
        return argument(parent as Ast.CallExpression | Ast.NewExpression, use, role);
    }
    fail(use, 'it is used in a way the compiler does not follow');
  };

  /** `receiver.name(...)` with the receiver a list or a container. */
  const method = (call: Ast.CallExpression, name: string, role: Role) => {
    const builtin = relations.builtin(call);
    if (builtin?.name !== name) return fail(call, `"${name}" is not a built-in method the compiler knows`);
    if (role === 'pairs' || role === 'pair') return fail(call, 'it calls a method of the entries');
    if (role === 'box') {
      if (FILLERS.has(name) || BOX_QUIET.has(name)) return;
      if (name === 'forEach' || name === 'map' || name === 'filter' || name === 'find' || name === 'some' || name === 'every' || name === 'flatMap') {
        const callback = call.arguments[0] && skipOuter(call.arguments[0]);
        if (!callback || !isFunction(callback)) return fail(call, `it hands what the container holds to "${name}"`);
        callbacks.set(callback, { call, method: name });
        for (const [index, each] of callback.parameters.entries()) if (index === 0) bind(each.name, 'box', each);
        if (name === 'filter' || name === 'find') push(call, 'box');
        return;
      }
      if (BOX_RESULTS.has(name)) return push(call, 'box');
      return fail(call, `it calls "${name}" of a container of the items`);
    }
    // A list of the items.
    if (name === 'entries') return push(call, 'pairs');
    if (name === 'reduce' || name === 'reduceRight') return fail(call, `"${name}" keeps the items in its accumulator`);
    if (ITEM_CALLBACKS.has(name)) {
      const callback = call.arguments[0] && skipOuter(call.arguments[0]);
      if (callback && isFunction(callback)) {
        callbacks.set(callback, { call, method: name });
        const count = name === 'sort' || name === 'toSorted' ? 2 : 1;
        for (const [index, each] of callback.parameters.entries()) {
          if (index < count) bind(each.name, 'item', each);
          // (The list itself, as the third parameter, is not followed.)
          else if (index === 2) return fail(each, 'the callback is given the list');
        }
      } else if (!(name === 'filter' && callback && relations.builtinValue(callback, 'Boolean')) && !((name === 'sort' || name === 'toSorted') && !callback)) {
        return fail(call, `"${name}" is handed a function the compiler does not follow`);
      }
      if (LIST_RESULTS.has(name)) push(call, 'list');
      else if (ITEM_RESULTS.has(name)) push(call, 'item');
      return;
    }
    if (LIST_RESULTS.has(name)) return push(call, 'list');
    if (ITEM_RESULTS.has(name)) return push(call, 'item');
    if (NO_ITEM.has(name)) return;
    fail(call, `it calls "${name}" of the list`);
  };

  /** An item, a list or a container handed to a call. */
  const argument = (call: Ast.CallExpression | Ast.NewExpression, use: Ast.Node, role: Role) => {
    const index = (call.arguments ?? []).findIndex((each: Ast.Node) => each === use);
    if (index < 0) return fail(use, 'it is called');
    const builtin = relations.builtin(call);
    if (builtin) {
      if (builtin.receiver && FILLERS.has(builtin.name)) {
        // `out.set(key, item)`: the key of a Map is kept too, but the walk follows only what is put into the container.
        return into(builtin.receiver, use);
      }
      if (CONTAINER_OF.has(builtin.name) && index === 0 && (role === 'list' || role === 'box')) {
        const mapper = call.arguments?.[1] && skipOuter(call.arguments[1]);
        if (builtin.name === 'Array.from' && mapper) return fail(call, '"Array.from" maps the items');
        return push(call, builtin.name === 'Array.from' && role === 'list' ? 'list' : 'box');
      }
      return fail(use, `it is handed to "${builtin.name}"`);
    }
    if (call.kind !== k.CallExpression || role === 'box' || role === 'pairs' || role === 'pair') return fail(use, 'it is handed to a function the compiler does not follow');
    const effects = relations.callee(call, index, role === 'list');
    if (!effects) return fail(use, 'it is handed to a function the compiler does not follow');
    // What the callee reads, by keys this call gives it: a literal, or a key this function is given.
    for (const each of effects.reads) {
      const path: EffectKey[] = [];
      for (const step of each.path) {
        if ('names' in step) {
          path.push(step);
          continue;
        }
        const given = call.arguments[step.parameter];
        const bound = given && keyOf(given);
        if (!bound) return fail(call, 'it hands the item on with a key the compiler cannot tell');
        path.push(bound);
      }
      reads.push({ path, at: call });
    }
    for (const each of effects.unresolved) unresolved.push(each);
    if (effects.transfers.length) push(call, 'box');
  };

  push(parameter.name, flow.items ? 'list' : 'item');
  bind(parameter.name, flow.items ? 'list' : 'item', parameter);
  for (let next = work.pop(); next; next = work.pop()) {
    // (The declared names themselves are bound above; their uses are visited.)
    if (next.node.parent?.kind === k.Parameter || next.node.parent?.kind === k.VariableDeclaration && (next.node.parent as Ast.VariableDeclaration).name === next.node) continue;
    if (next.node.parent?.kind === k.BindingElement && (next.node.parent as Ast.BindingElement).name === next.node) continue;
    if (unresolved.length > 32) break;
    visit(next.node, next.role);
  }
  return { reads, transfers, unresolved };
}
