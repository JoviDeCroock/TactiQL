/**
 * The walk of a generic function's body (`checkBody`): each use of an item, a list or a container of them, from the
 * parameter the data enters at, what reads it and where it goes (a method of a list, a call, an element), and the
 * summary (`Effects`) once every use is visited.
 */
import type { Ast } from '../checker/backend.ts';
import type { EffectKey, Effects, UnresolvedKind } from './generic-effects.ts';
import { BOX_QUIET, BOX_RESULTS, CONTAINER_OF, FILLERS, GenericValues, INSERTS, ITEM_CALLBACKS, ITEM_RESULTS, LIST_RESULTS, NO_ITEM, type Role, VISITS, WHOLE } from './generic-values.ts';

export class GenericWalk extends GenericValues {
  /** A use of an item, a list or a container: what reads it, where it goes. */
  private visit(node: Ast.Node, role: Role) {
    const { k, fn, relations, putIn } = this;
    let use = node;
    while (use.parent && this.isWrapper(use.parent)) use = use.parent;
    const parent = use.parent;
    if (!parent) return this.fail(use, 'it is used where the compiler cannot see');
    if (this.written(use)) return this.overwritten(use, role);
    switch (parent.kind) {
      case k.PropertyAccessExpression: {
        const access = parent as Ast.PropertyAccessExpression;
        if (access.expression !== use) break;
        const name = access.name.text;
        if (role === 'item') return this.read({ names: [name] }, access);
        if (!this.called(access)) {
          if (name === 'length' || name === 'size') return;
          break;
        }
        return this.method(access.parent as Ast.CallExpression, name, role);
      }
      case k.ElementAccessExpression: {
        const access = parent as Ast.ElementAccessExpression;
        // `acc[item]`: the item as a key, turned into a string by the language, reads none of its fields.
        if (access.argumentExpression === use && role === 'item') return;
        if (access.expression !== use) break;
        if (role === 'item') {
          // (`delete copy[key]` on a copy of the item's fields, typed as the item: it removes a field and reads none.)
          if (access.parent?.kind === k.DeleteExpression) return;
          const step = this.keyOf(access.argumentExpression);
          if (!step) return this.fail(access, 'it reads the item by a key the compiler cannot tell', 'key');
          return this.read(step, access);
        }
        if (role === 'pair') {
          // `entry[1]` is the item, `entry[0]` its index.
          const names = relations.literalNames(access.argumentExpression);
          if (names?.length === 1 && names[0] === '0') return;
          if (names?.length === 1 && names[0] === '1') return this.push(access, 'item');
          break;
        }
        if (role === 'pairs') break;
        // `items[0]`, `out[key] = [item]`, `(out[key] ??= []).push(item)`.
        if (this.written(access)) {
          if (role !== 'box') return this.fail(access, 'it writes into the list');
          if (access.parent?.kind === k.BinaryExpression) putIn.push((access.parent as Ast.BinaryExpression).right);
          const operator = (access.parent as Ast.BinaryExpression).operatorToken?.kind;
          // (The value of `out[key] ??= []` is what `out` holds there.)
          if (operator === k.QuestionQuestionEqualsToken || operator === k.BarBarEqualsToken || operator === k.AmpersandAmpersandEqualsToken) this.push(access.parent!, 'box');
          return;
        }
        // (A count or a flag kept in the container, `acc[id] ?? 0`, holds no object.)
        if (role === 'box' && relations.holdsNothing(access)) return;
        return this.push(access, role === 'list' ? 'item' : 'box');
      }
      case k.ReturnStatement:
        return this.returned(use, role);
      case k.ArrowFunction:
        if ((parent as Ast.ArrowFunction).body === use) return this.returned(use, role);
        break;
      case k.Parameter: {
        // `list: readonly T[] = items`: another parameter that is the data where the call does not pass it.
        const declared = parent as Ast.ParameterDeclaration;
        if (declared.initializer !== use || declared.name.kind !== k.Identifier || relations.keyParameter(fn, declared.name) === undefined) break;
        return this.bind(declared.name, role, declared);
      }
      case k.VariableDeclaration: {
        const declaration = parent as Ast.VariableDeclaration;
        if (declaration.initializer !== use) break;
        if (role === 'pairs' && declaration.name.kind !== k.Identifier) break;
        return this.bind(declaration.name, role, declaration);
      }
      case k.ForOfStatement: {
        const loop = parent as Ast.ForOfStatement;
        const initializer = loop.initializer;
        // (`for (x of others)`, with `x` a variable that also holds the data.)
        if (initializer === use) return void putIn.push(loop.expression);
        if (loop.expression !== use || role === 'item' || role === 'pair') break;
        const each = role === 'list' ? 'item' : role === 'pairs' ? 'pair' : 'box';
        if (initializer.kind === k.Identifier) return this.assign(initializer as Ast.Identifier, each, use);
        if (initializer.kind !== k.VariableDeclarationList) return this.fail(use, 'its items are assigned to a variable declared elsewhere');
        const declared = (initializer as Ast.VariableDeclarationList).declarations[0];
        if (!declared) break;
        return this.bind(declared.name, each, declared);
      }
      case k.SpreadElement: {
        // `[...items]`: a new list of the same items; what else it holds is beside them (`[...items, extra]`).
        const literal = parent.parent;
        // `kept.push(...items)`: its items put into `kept`, as `kept.push(item)` puts one.
        if ((role === 'list' || role === 'box') && (literal?.kind === k.CallExpression || literal?.kind === k.NewExpression)) {
          const builtin = relations.builtin(literal as Ast.CallExpression | Ast.NewExpression);
          if (builtin?.receiver && FILLERS.has(builtin.name)) return this.into(builtin.receiver, parent);
          // (`Array.of(...items)`, `out.concat(...lists)`: a list that holds them.)
          if (builtin?.name === 'Array.of' || (builtin?.receiver && builtin.name === 'concat')) {
            putIn.push(...(builtin.receiver ? [builtin.receiver] : []),
              ...((literal as Ast.CallExpression).arguments ?? []).filter((each: Ast.Node) => each !== parent));
            return this.push(literal, 'box');
          }
          break;
        }
        if (role === 'item' || role === 'pair' || literal?.kind !== k.ArrayLiteralExpression) break;
        this.besideIn(literal as Ast.ArrayLiteralExpression, parent);
        // (Of data taken out of a structure, nothing else follows a copy that is filled further, `out.push(item)`.)
        return this.push(literal, role === 'list' && !this.flow.starts ? 'list' : 'box');
      }
      case k.BindingElement:
        // `const [first = other] = items`: the default, where it is not given.
        if ((parent as Ast.BindingElement).initializer === use) return this.bind((parent as Ast.BindingElement).name!, role, parent);
        break;
      case k.ArrayLiteralExpression:
        // `[item]`: a container of it, followed where it goes.
        return this.push(parent, 'box');
      case k.SpreadAssignment:
        // `{ ...item }`: a copy of its fields, followed as a container of the item.
        if (role === 'item' && parent.parent?.kind === k.ObjectLiteralExpression) return this.push(parent.parent, 'box');
        break;
      case k.PropertyAssignment:
      case k.ShorthandPropertyAssignment:
        this.kept.push(parent);
        if (parent.parent?.kind === k.ObjectLiteralExpression) return this.push(parent.parent, 'box');
        break;
      case k.ConditionalExpression: {
        const conditional = parent as Ast.ConditionalExpression;
        if (conditional.condition === use) return;
        putIn.push(conditional.whenTrue === use ? conditional.whenFalse : conditional.whenTrue);
        return this.push(conditional, role);
      }
      case k.BinaryExpression: {
        const binary = parent as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator === k.EqualsEqualsEqualsToken || operator === k.ExclamationEqualsEqualsToken ||
            operator === k.EqualsEqualsToken || operator === k.ExclamationEqualsToken) return;
        // `key in item`: whether the field is there, which it is only when it is selected.
        if (operator === k.InKeyword && binary.right === use && role === 'item') return this.presence(binary.left, binary);
        if (operator === k.InKeyword && binary.right === use) return;
        if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) {
          if (operator === k.AmpersandAmpersandToken && binary.left === use) return;
          // (`a ?? make()`: the other side is a value too, which has to be one the walk accounts for.)
          putIn.push(binary.left === use ? binary.right : binary.left);
          return this.push(binary, role);
        }
        if (operator === k.EqualsToken && binary.right === use) {
          const left = this.skipOuter(binary.left);
          if (left.kind === k.ElementAccessExpression || left.kind === k.PropertyAccessExpression) {
            this.into((left as Ast.ElementAccessExpression | Ast.PropertyAccessExpression).expression, use);
            return this.push(binary, role);
          }
          // (`previous = row`, with `previous` declared outside the function: a store the call cannot see.)
          if (left.kind === k.Identifier) {
            this.assign(left as Ast.Identifier, role, use);
            return this.push(binary, role);
          }
          if (left.kind === k.ArrayLiteralExpression && (role === 'list' || role === 'box')) return this.assignParts(left as Ast.ArrayLiteralExpression, role, use);
        }
        // `x ??= item`: the variable, and what the assignment gives.
        if ((operator === k.QuestionQuestionEqualsToken || operator === k.BarBarEqualsToken || operator === k.AmpersandAmpersandEqualsToken) && binary.right === use) {
          const left = this.skipOuter(binary.left);
          if (left.kind === k.Identifier) this.assign(left as Ast.Identifier, role, use);
          else if (left.kind === k.ElementAccessExpression || left.kind === k.PropertyAccessExpression) this.into((left as Ast.ElementAccessExpression).expression, use);
          else break;
          return this.push(binary, role);
        }
        // (`(log(), item)`.)
        if (operator === k.CommaToken) return binary.right === use ? this.push(binary, role) : undefined;
        break;
      }
      case k.PrefixUnaryExpression:
        if ((parent as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) return;
        break;
      case k.AwaitExpression:
        return this.push(parent, role);
      case k.TemplateSpan:
        // (Handed to the function before the template, as an argument.)
        if (parent.parent?.parent?.kind === k.TaggedTemplateExpression) return this.fail(use, "it is handed to a template's function");
        return;
      // (`(node): node is T => ...`: the name, in the type.)
      case k.TypePredicate:
      case k.TypeOfExpression:
      case k.VoidExpression:
      case k.ExpressionStatement:
        return;
      case k.ForInStatement:
        if ((parent as Ast.ForInStatement).expression !== use) break;
        // (Over a list: its indices, and each item read by one is followed where it is read.)
        if (role === 'list') return;
        if (role === 'item') return this.fail(use, 'it lists the fields of the item with for...in', 'whole', { reader: 'for...in', lists: true });
        break;
      case k.IfStatement:
      case k.WhileStatement:
      case k.DoStatement:
        if ((parent as Ast.IfStatement).expression === use) return;
        break;
      case k.CallExpression:
      case k.NewExpression:
        return this.argument(parent as Ast.CallExpression | Ast.NewExpression, use, role);
      case k.JsxExpression:
      case k.JsxSpreadAttribute:
        if (role !== 'pairs' && role !== 'pair' && (relations.loose || relations.looseInJsx(parent, use))) return this.jsx(parent, use, role);
        break;
    }
    this.fail(use, 'it is used in a way the compiler does not follow');
  }

  /** A variable or a pattern that holds the data, where it is given something else (`x = other`, `[a, b] = [b, a]`). */
  private overwritten(use: Ast.Node, role: Role): void {
    const { k, putIn } = this;
    const binary = use.parent as Ast.BinaryExpression;
    const operator = binary.kind === k.BinaryExpression ? binary.operatorToken.kind : undefined;
    const maybe = operator === k.QuestionQuestionEqualsToken || operator === k.BarBarEqualsToken || operator === k.AmpersandAmpersandEqualsToken;
    if (operator !== k.EqualsToken && !maybe) return this.fail(use, 'it is assigned');
    // (A pattern: what each part of it is given is followed from the right side.)
    if (use.kind !== k.ArrayLiteralExpression) putIn.push(binary.right);
    if (maybe) this.push(binary, role);
  }

  /** The functions of a callback argument, each parameter bound: the items (or what the container holds), then the list. */
  private callback(call: Ast.CallExpression, name: string, fns: readonly (Ast.ArrowFunction | Ast.FunctionExpression)[], role: 'list' | 'box'): void {
    const { relations, callbacks } = this;
    const sorts = name === 'sort' || name === 'toSorted';
    for (const one of fns) {
      callbacks.set(one, { call, method: name });
      for (const [index, parameter] of one.parameters.entries()) {
        if (role === 'list') {
          const count = sorts ? 2 : 1;
          if (parameter.dotDotDotToken) {
            this.restArguments(parameter, index, count);
            break;
          }
          if (index < count) this.bind(parameter.name, 'item', parameter);
          // (The list itself.)
          else if (index === 2) this.bind(parameter.name, 'list', parameter);
        } else if (parameter.dotDotDotToken) this.fail(parameter, 'it takes apart the arguments of the callback', 'unfollowed');
        // (A Map's `(value, key, map)`, a Set's `(value, value, set)`, a list's `(item, index, list)`: a key may be an item too.)
        else if (parameter.name.kind !== this.k.Identifier || !relations.holdsNothing(parameter.name)) this.bind(parameter.name, 'box', parameter);
      }
    }
  }

  /** What a function handed on by name to be run with an item does with it: it is given no key, and may give the item back (`items.map(same)`). */
  private ran(call: Ast.CallExpression, name: string, effects: Effects): void {
    const named = effects.reads.filter((each) => each.path.every((step) => 'names' in step));
    this.reads.push(...named.map(({ path }) => ({ path, at: call })));
    this.unresolved.push(...effects.unresolved.filter((each) => each.parameter === undefined));
    if (effects.transfers.length && (name === 'map' || name === 'flatMap')) this.push(call, 'box');
    if (effects.recursive || named.length < effects.reads.length || effects.unresolved.some((each) => each.parameter !== undefined)) {
      this.fail(call, 'it hands the items to a function the compiler does not follow', 'unfollowed');
    }
  }

  /** A promise of the data: what awaits it there has the data, and so has what `then` runs. False where it goes anywhere else. */
  private promised(call: Ast.Node, role: 'item' | 'list' | 'box'): boolean {
    const { k, callbacks, relations } = this;
    let promise = call;
    while (promise.parent?.kind === k.ParenthesizedExpression) promise = promise.parent;
    if (promise.parent?.kind === k.AwaitExpression) {
      this.push(promise.parent, role);
      return true;
    }
    const then = promise.parent?.kind === k.PropertyAccessExpression && (promise.parent as Ast.PropertyAccessExpression).name.text === 'then' ? promise.parent.parent as Ast.CallExpression : undefined;
    if (then?.kind !== k.CallExpression || !then.arguments[0]) return false;
    const each = this.callbackFns(then.arguments[0]);
    const ran = each || role !== 'item' ? undefined : relations.runs(this.skipOuter(then.arguments[0]), [0]);
    for (const one of each ?? []) {
      callbacks.set(one, { call: then, method: 'map' });
      if (one.parameters[0]) this.bind(one.parameters[0].name, role, one.parameters[0]);
    }
    for (const effects of ran ?? []) this.ran(then, 'map', effects);
    return !!each || !!ran;
  }

  /** `receiver.name(...)` with the receiver a list or a container. */
  private method(call: Ast.CallExpression, name: string, role: Role) {
    const { fn, relations, putIn } = this;
    const builtin = relations.builtin(call);
    if (builtin?.name !== name) return this.fail(call, `"${name}" is not a built-in method the compiler knows`);
    if (role === 'pairs' || role === 'pair') return this.fail(call, 'it calls a method of the entries');
    if (role === 'box') {
      if (FILLERS.has(name)) {
        putIn.push(...call.arguments);
        return;
      }
      if (BOX_QUIET.has(name)) return;
      if (ITEM_CALLBACKS.has(name)) {
        const each = this.callbackFns(call.arguments[0]);
        if (each) this.callback(call, name, each, 'box');
        else if (call.arguments.length && !relations.builtinValue(this.skipOuter(call.arguments[0]!), 'Boolean')) return this.fail(call, `it hands what the container holds to "${name}"`);
        if (BOX_RESULTS.has(name)) this.push(call, 'box');
        return;
      }
      if (name === 'reduce' || name === 'reduceRight') return this.reduce(call, name, 'box');
      const inserted = INSERTS[name];
      if (inserted) putIn.push(...call.arguments.slice(inserted.from));
      if (BOX_RESULTS.has(name)) return this.push(call, 'box');
      return this.fail(call, `it calls "${name}" of a container of the items`);
    }
    // A list of the items.
    if (name === 'entries') return this.push(call, 'pairs');
    if (name === 'reduce' || name === 'reduceRight') return this.reduce(call, name, 'item');
    if (ITEM_CALLBACKS.has(name)) {
      const callback = call.arguments[0] && this.skipOuter(call.arguments[0]);
      const each = this.callbackFns(call.arguments[0]);
      if (each) {
        this.callback(call, name, each, 'list');
      } else if (!(name === 'filter' && callback && relations.builtinValue(callback, 'Boolean')) && !((name === 'sort' || name === 'toSorted') && !callback)) {
        const typed = !!callback && relations.typedCallback(fn, callback, 0);
        const why = `"${name}" is handed a function the compiler does not follow`;
        // (`items.map(show)` of `show: (item: any) => unknown` is `show(item)` for each: said at the call, as that is. So
        // is the list, its third argument, typed so.)
        const loose = callback && relations.looseCallback(callback, name === 'sort' || name === 'toSorted' ? [0, 1] : [0, 2]);
        const parameter = callback && relations.keyParameter(fn, callback);
        const ran = loose || typed || !callback ? undefined : relations.runs(callback, name === 'sort' || name === 'toSorted' ? [0, 1] : [0]);
        if (ran) {
          for (const effects of ran) this.ran(call, name, effects);
        } else if (loose && parameter !== undefined) this.handedTo(callback, call, why);
        else if (loose) this.fail(call, 'it hands it to a place typed to take any value', 'loose', { reader: loose.callee, place: loose.place, typed: loose.typed });
        else if (!typed || name === 'sort' || name === 'toSorted') return this.fail(call, why);
      }
      if (LIST_RESULTS.has(name)) this.push(call, 'list');
      else if (ITEM_RESULTS.has(name)) this.push(call, 'item');
      return;
    }
    if (name === 'concat') putIn.push(...call.arguments);
    const inserted = INSERTS[name];
    if (inserted) putIn.push(...call.arguments.slice(inserted.from));
    if (LIST_RESULTS.has(name)) return this.push(call, 'list');
    if (ITEM_RESULTS.has(name)) return this.push(call, 'item');
    if (NO_ITEM.has(name)) return;
    this.fail(call, `it calls "${name}" of the list`);
  }

  /**
   * `items.reduce((out, item) => ..., {})`: an accumulator that starts as a new container (or as no object) holds the items
   * put into it; one that starts as the first item is an item, and one that starts as another value is that value.
   */
  private reduce(call: Ast.CallExpression, name: string, role: 'item' | 'box'): void {
    const { relations, callbacks, putIn } = this;
    const callback = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!callback || !this.isFunction(callback)) return this.fail(call, `"${name}" is handed a function the compiler does not follow`);
    const start = call.arguments[1];
    const [accumulator, item, , list] = callback.parameters;
    if (callback.parameters.some((each) => !!each.dotDotDotToken)) return this.fail(call, 'it takes apart the arguments of the callback', 'unfollowed');
    const fresh = !!start && this.fresh(this.skipOuter(start));
    const nothing = !!start && !fresh && relations.holdsNothing(start);
    // (`reduce((a, b) => b, items[0])`: an item where the data says so, by the type the accumulator has.)
    const started = !!start && !fresh && !nothing;
    const same = started && !!accumulator && relations.isItem(accumulator.name);
    if (started && !same) return this.fail(start, 'its accumulator starts as a value the compiler does not follow');
    if (same) putIn.push(start);
    callbacks.set(callback, { call, method: 'reduce' });
    if (item && (item.name.kind !== this.k.Identifier || role === 'item' || !relations.holdsNothing(item.name))) this.bind(item.name, role, item);
    if (list) this.bind(list.name, role === 'item' ? 'list' : 'box', list);
    if (accumulator && (!start || fresh || same)) this.bind(accumulator.name, fresh ? 'box' : role, accumulator);
  }

  /** An item, a list or a container handed to a call. */
  private argument(call: Ast.CallExpression | Ast.NewExpression, use: Ast.Node, role: Role) {
    const { k, fn, relations, flow, reads, unresolved, callbacks, putIn, selfCalls } = this;
    const index = (call.arguments ?? []).findIndex((each: Ast.Node) => each === use);
    if (index < 0) return this.fail(use, 'it is called');
    const builtin = relations.builtin(call);
    if (builtin) {
      if (builtin.receiver && FILLERS.has(builtin.name)) {
        // `out.set(key, item)`: the key of a Map is kept too, but the walk follows only what is put into the container.
        return this.into(builtin.receiver, use);
      }
      // `out.splice(0, 0, item)`, `out.with(0, item)`: into the list, or into the copy it returns.
      const inserted = builtin.receiver ? INSERTS[builtin.name] : undefined;
      if (inserted && index >= inserted.from) {
        if (!inserted.copy) return this.into(builtin.receiver!, use);
        putIn.push(builtin.receiver!, ...(call.arguments ?? []).slice(inserted.from).filter((each: Ast.Node) => each !== use));
        return this.push(call, 'box');
      }
      // `keys.reduce((out, key) => ..., { ...item })`: the accumulator starts as the container (or as the item).
      if ((builtin.name === 'reduce' || builtin.name === 'reduceRight') && builtin.receiver && index === 1 && (role === 'box' || role === 'item')) {
        const callback = call.arguments?.[0] && this.skipOuter(call.arguments[0]);
        if (!callback || !this.isFunction(callback) || !callback.parameters[0]) return this.fail(call, `"${builtin.name}" is handed a function the compiler does not follow`);
        callbacks.set(callback, { call: call as Ast.CallExpression, method: 'reduce' });
        return this.bind(callback.parameters[0].name, role, callback.parameters[0]);
      }
      if (builtin.name === 'Object.hasOwn' && index === 0 && role === 'item' && call.arguments?.[1]) return this.presence(call.arguments[1], call);
      // `Reflect.get(item, key)`: `item[key]`.
      if (builtin.name === 'Reflect.get' && index === 0 && role === 'item' && call.arguments?.[1]) {
        const step = this.keyOf(call.arguments[1]);
        return step ? this.read(step, call) : this.fail(call, 'it reads the item by a key the compiler cannot tell', 'key');
      }
      // `first.concat(second)`, `first.concat(item)`: a list of both, its other parts beside them.
      if (builtin.name === 'concat' && builtin.receiver && role !== 'pairs' && role !== 'pair') {
        putIn.push(builtin.receiver, ...(call.arguments ?? []).filter((each: Ast.Node) => each !== use));
        return this.push(call, role === 'box' ? 'box' : 'list');
      }
      if (builtin.name === 'Promise.resolve' && index === 0 && role !== 'pairs' && role !== 'pair' && this.promised(call, role)) return;
      const whole = WHOLE[builtin.name];
      if (whole && index === 0 && (role === 'item' || (!whole.lists && role !== 'pairs' && role !== 'pair'))) {
        return this.fail(use, `it hands it to ${whole.reader}`, 'whole', whole);
      }
      if (whole?.lists && index === 0 && role === 'list' && builtin.name === 'Object.keys') return;
      // `Object.groupBy(items, (item) => ...)`: lists of the items, by key.
      if ((builtin.name === 'Object.groupBy' || builtin.name === 'Map.groupBy') && index === 0 && role === 'list') {
        const each = this.callbackFns(call.arguments?.[1]);
        if (!each) return this.fail(call, `"${builtin.name}" is handed a function the compiler does not follow`);
        this.callback(call as Ast.CallExpression, 'groupBy', each, 'list');
        return this.push(call, 'box');
      }
      if (CONTAINER_OF.has(builtin.name) && index === 0 && (role === 'list' || role === 'box')) {
        const mapper = builtin.name === 'Array.from' ? call.arguments?.[1] : undefined;
        if (mapper) {
          const each = this.callbackFns(mapper);
          const ran = each || role !== 'list' ? undefined : relations.runs(this.skipOuter(mapper), [0]);
          if (ran) return ran.forEach((effects) => this.ran(call as Ast.CallExpression, 'map', effects));
          if (!each) return this.fail(call, '"Array.from" is handed a function the compiler does not follow');
          for (const one of each) {
            callbacks.set(one, { call: call as Ast.CallExpression, method: 'map' });
            if (one.parameters[0]) this.bind(one.parameters[0].name, role === 'list' ? 'item' : 'box', one.parameters[0]);
          }
          return;
        }
        return this.push(call, builtin.name === 'Array.from' && role === 'list' ? 'list' : 'box');
      }
      if (relations.loose && role !== 'pairs' && role !== 'pair') {
        // (A copy of what it is given, followed as the data itself.)
        if (builtin.name === 'structuredClone' && index === 0) return this.push(call, role);
        const handed = relations.loose.handed(call);
        if (handed === 'quiet') return;
        if (handed) return this.fail(use, `it hands it to ${handed}`, 'outside', { reader: handed });
      }
      return this.fail(use, `it is handed to "${builtin.name}"`);
    }
    if (relations.loose && role !== 'pairs' && role !== 'pair') {
      const handed = relations.loose.handed(call);
      if (handed === 'quiet') return;
      if (handed) return this.fail(use, `it hands it to ${handed}`, 'outside', { reader: handed });
    }
    if (call.kind !== k.CallExpression || role === 'pairs' || role === 'pair') return this.fail(use, 'it is handed to a function the compiler does not follow');
    // `key(item)` with `key: (item: T) => string` a parameter: the caller's function, followed there with the data. So is
    // `show(items)` with `show: (items: readonly T[]) => unknown`, given the list.
    if ((role === 'item' || role === 'list') && relations.callbackParameter(fn, call as Ast.CallExpression, index, role === 'list') !== undefined) return;
    if ((role === 'item' || role === 'list') && relations.typedCallback(fn, (call as Ast.CallExpression).expression, index, role === 'list')) return;
    const effects = role === 'box' ? undefined : relations.callee(call, index, role === 'list');
    if (!effects) return this.handedOff(call as Ast.CallExpression, use);
    // This function again, with the data where it takes it: what it reads there by the keys this call gives, bound when
    // the walk is done. Another function walked now calls this one back: not followed, and said.
    if (effects.recursive === fn && index === flow.index) {
      selfCalls.push(call as Ast.CallExpression);
      return;
    }
    if (effects.recursive) return this.fail(use, 'it hands it to a function that calls this one back with it', 'unfollowed');
    // What the callee reads, by keys this call gives it: a literal, or a key this function is given.
    for (const each of effects.reads) {
      const path: EffectKey[] = [];
      for (const step of each.path) {
        if ('names' in step) {
          path.push(step);
          continue;
        }
        if ('returned' in step) return this.fail(call, 'it hands the item on with a key a function returns', 'key');
        const at = this.keyAt(call as Ast.CallExpression, step.parameter, effects);
        // (Each key of a list: what this call passes there is a list of keys this function is given, `pick(xs, keys)`.)
        const bound = step.each ? at && 'parameter' in at && !at.each ? { parameter: at.parameter, each: true as const } : undefined : at;
        if (!bound) return this.fail(call, 'it hands the item on with a key the compiler cannot tell', 'key');
        path.push(bound);
      }
      reads.push({ path, at: call });
    }
    for (const each of effects.unresolved) {
      // An escape into a parameter of the function called: into what this call passes there.
      const given = each.parameter === undefined ? undefined : call.arguments[each.parameter];
      if (each.parameter === undefined) unresolved.push(each);
      else if (!given) this.fail(call, 'it hands the item on to a parameter this call does not pass');
      else if (!each.handed) this.into(given, use);
      else this.handedTo(given, use, each.why);
    }
    if (effects.kept) this.kept.push(...effects.kept);
    // (What it returns: the item handed, the list, or a container of them, `pass(item)[key]` reading the item.)
    if (effects.transfers.length) this.push(call, effects.returns === 'item' || effects.returns === 'list' ? effects.returns : 'box');
  }

  /**
   * Data typed loosely in JSX, or data of a type parameter at a prop typed loosely: rendered as a child (which reads no field: an object there throws), or handed to an element
   * as an attribute or in a spread, where `LooseRelations.element` says what the element does with it.
   */
  private jsx(parent: Ast.Node, use: Ast.Node, role: 'item' | 'list' | 'box'): void {
    const { k, relations, reads, unresolved } = this;
    let opening: Ast.Node | undefined;
    let name: string | undefined;
    if (parent.kind === k.JsxSpreadAttribute) opening = parent.parent?.parent;
    else {
      const attribute = parent.parent;
      if (attribute?.kind === k.JsxElement) {
        // `<Slot>{account}</Slot>`: its prop `children`. (A package's component renders it.)
        const found = relations.element((attribute as Ast.JsxElement).openingElement, 'children', role);
        if (found && (found === 'quiet' || 'outside' in found)) return;
        [opening, name] = [(attribute as Ast.JsxElement).openingElement, 'children'];
      } else {
        if (attribute?.kind !== k.JsxAttribute) return;
        const written = (attribute as Ast.JsxAttribute).name;
        name = written.kind === k.Identifier ? (written as Ast.Identifier).text : undefined;
        if (name === undefined) return this.fail(use, 'it is handed to an attribute the compiler does not follow');
        opening = attribute.parent?.parent;
      }
    }
    if (!opening || (opening.kind !== k.JsxOpeningElement && opening.kind !== k.JsxSelfClosingElement)) return this.fail(use, 'it is used in a way the compiler does not follow');
    const found = relations.element(opening as Ast.JsxOpeningLikeElement, name, role);
    if (found === 'quiet') return;
    if (!found && relations.loose) return this.fail(use, 'it is handed to an element the compiler does not follow');
    if (!found) return this.fail(use, 'it hands the data to an element that does not say what it is', 'unfollowed');
    if ('outside' in found) return this.fail(use, `it hands it to ${found.outside}`, 'outside', { reader: found.outside });
    if (found.effects.kept) this.kept.push(...found.effects.kept);
    for (const each of found.effects.reads) {
      if (each.path.some((step) => !('names' in step))) return this.fail(use, 'it hands it on to a component that reads it by a key it is given', 'key');
      reads.push({ path: each.path, at: use });
    }
    for (const each of found.effects.unresolved) {
      if (each.parameter === undefined) unresolved.push(each);
      else this.fail(use, 'it hands it on to a component that puts it where its props are given', 'unfollowed');
    }
  }

  /** Data handed to a call the walk does not follow: a function the caller passes is an escape, any other call is left to the analysis. */
  private handedOff(call: Ast.CallExpression, use: Ast.Node): void {
    const { fn, relations, flow } = this;
    // (Handed to a place typed to take anything, `opaque(value: unknown)`: what it reads is out of sight, as in plain code.)
    // (Not a function the caller passes: that is said as one, `handedTo`.)
    const passed = relations.keyParameter(fn, call.expression);
    const loose = passed === undefined || passed === flow.index ? relations.looseAt(call, use) : undefined;
    // (`quiet`: a call that reads no field of what it takes, `refetch(target)`.)
    if (loose === 'quiet') return;
    if (loose) return this.fail(use, 'it hands it to a place typed to take any value', 'loose', { reader: loose.callee, place: loose.place, typed: loose.typed });
    this.handedTo(call.expression, use, 'it is handed to a function the compiler does not follow',
      relations.plainCallee(call, call.arguments.indexOf(use as Ast.Expression)) ? 'unfollowed' : 'shape');
  }

  private handedTo(callee: Ast.Node, use: Ast.Node, why: string, kind: UnresolvedKind = 'shape'): void {
    const { fn, relations, flow } = this;
    const index = relations.keyParameter(fn, callee);
    const name = this.skipOuter(callee);
    if (index !== undefined && index !== flow.index) {
      return this.fail(use, `it hands it to "${(name as Ast.Identifier).text}", a function the caller passes`, 'escape', { parameter: index, handed: true });
    }
    // (A function no type parameter of its follows the data into, `opaque({ row })`: the body sees no schema type there, and nothing else would say it.)
    this.fail(use, why, kind);
  }

  /** What the function does with the data: the walk from where it enters, then what is checked when it is done. */
  effects(): Effects {
    const { k, fn, relations, flow, reads, transfers, sources, unresolved, parameter, seen, work, putIn, transferRoles, selfCalls } = this;
    if (flow.starts) for (const start of flow.starts) this.push(start.node, start.role);
    else if (parameter) {
      this.push(parameter.name, flow.items ? 'list' : 'item');
      this.bind(parameter.name, flow.items ? 'list' : 'item', parameter);
    }
    let visits = 0;
    for (let next = work.pop(); next; next = work.pop()) {
      // (The declared names themselves are bound above; their uses are visited.)
      if (next.node.parent?.kind === k.Parameter && (next.node.parent as Ast.ParameterDeclaration).name === next.node ||
          next.node.parent?.kind === k.VariableDeclaration && (next.node.parent as Ast.VariableDeclaration).name === next.node) continue;
      if (next.node.parent?.kind === k.BindingElement && (next.node.parent as Ast.BindingElement).name === next.node) continue;
      // (A bound on the walk, said where it stops: a read it has not reached yet is never dropped without a diagnostic.)
      if (++visits > VISITS) {
        unresolved.push({ at: next.node, why: 'it uses the data in more places than the compiler follows', kind: 'unfollowed', capped: true });
        break;
      }
      this.visit(next.node, next.role);
    }
    // What this function reads by a key parameter, where a call of itself gives another key there (`pick(xs, 'text', 0)`):
    // read by that key too, until no call gives a new one.
    const known = new Set(reads.map((each) => JSON.stringify(each.path)));
    for (let grew = selfCalls.length > 0; grew && known.size <= 64;) {
      grew = false;
      for (const call of selfCalls) {
        for (const each of [...reads]) {
          const path: EffectKey[] = [];
          for (const step of each.path) {
            const given = 'parameter' in step ? call.arguments[step.parameter] : 'returned' in step ? call.arguments[step.returned] : undefined;
            const same = given && relations.keyParameter(fn, given) === ('parameter' in step ? step.parameter : 'returned' in step ? step.returned : -1);
            if (!given || same || 'names' in step) {
              path.push(step);
              continue;
            }
            const key = 'parameter' in step ? this.keyOf(given) : undefined;
            const bound = 'parameter' in step && step.each ? key && 'parameter' in key && !key.each ? { parameter: key.parameter, each: true as const } : undefined : key;
            if (!bound) {
              this.fail(call, 'it calls itself with a key the compiler cannot tell', 'key');
              break;
            }
            path.push(bound);
          }
          if (path.length !== each.path.length) continue;
          const id = JSON.stringify(path);
          if (known.has(id)) continue;
          known.add(id);
          reads.push({ path, at: call });
          grew = true;
        }
      }
    }
    if (known.size > 64) this.fail(fn, 'it calls itself with too many keys to follow', 'unfollowed');
    for (const put of putIn) {
      const value = put.kind === k.SpreadElement ? (put as Ast.SpreadElement).expression : put;
      const node = this.skipOuter(value);
      const held = (['item', 'list', 'box', 'read'] as const).some((role) => seen.has(`${this.key(value)}:${role}`) || seen.has(`${this.key(node)}:${role}`));
      const empty = (node.kind === k.ArrayLiteralExpression && !(node as Ast.ArrayLiteralExpression).elements.length) ||
        (node.kind === k.ObjectLiteralExpression && !(node as Ast.ObjectLiteralExpression).properties.length);
      if (held || empty || relations.holdsNothing(value) || this.inert(node)) continue;
      // Another parameter of the function: a source the call passes (or a default it does not).
      const other = relations.keyParameter(fn, value);
      if (other !== undefined && other !== flow.index) {
        if (!sources.includes(other)) sources.push(other);
        continue;
      }
      this.fail(value, 'it puts a value the compiler does not follow beside the data', 'beside');
    }
    const only = transferRoles.size === 1 ? [...transferRoles][0] : undefined;
    const defaults = fn.parameters.map((each) => each.initializer ? this.keyOf(each.initializer) : each.questionToken ? { names: [] } : undefined);
    return { reads, transfers, sources, unresolved, returns: only === 'item' || only === 'list' ? only : 'box', defaults, ...(this.kept.length ? { kept: this.kept } : {}) };
  }
}
