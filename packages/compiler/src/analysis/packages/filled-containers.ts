/**
 * Data put into a list, Map, Set, record or object made before (`rows.push(todo)`, `byId.set(id, todo)`): what is read
 * of the container is read of the data put in, or the put is said.
 */
import { basename } from 'node:path';
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { FILLER_CALLS, FILLERS, ITEM_CALLBACKS, SAME_ITEMS } from '../builtins.ts';
import { codes, type Diagnostic } from '../../diagnostics/diagnostics.ts';
import { dataProps, elementPropReads, type ElementPropRead } from '../element-props.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { Getters } from './getters.ts';

export abstract class FilledContainers extends Getters {
  /** Values put into a Map, Set or list typed loosely (see `putIntoContainer`), whose key may be read for the put alone. */
  protected putLoosely = new Set<string>();
  /** What `fillingFunctions` found, once. */
  private fillers: ReadonlySet<string> | undefined;

  private elementReads?: readonly ElementPropRead[];

  private propsOfData?: ReadonlySet<string>;

  protected isLooseList(expected: Sync.Type): boolean {
    const type = this.checker.getNonNullableType(this.constraintOf(expected));
    if (!this.facts.isArray(type)) return false;
    const [item] = this.facts.typeArguments(type);
    return !!item && this.isLoose(item);
  }

  /**
   * Whether a type is a Map, Set or WeakMap of the language whose values say nothing of what is read of them (`any`,
   * `unknown`, `object`): a place that reads what it holds as anything. (Keys, and what a WeakSet holds, are compared.)
   */
  protected looseContainer(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!(type.flags & TypeFlags.Object)) return false;
    const name = type.getSymbol()?.name ?? '';
    const held = /^(Readonly)?Map$|^WeakMap$/.test(name) ? this.facts.typeArguments(type)[1] : /^(Readonly)?Set$/.test(name) ? this.facts.typeArguments(type)[0] : undefined;
    return !!held && this.saysNothing(held);
  }

  /** Whether a type says nothing of what is read of a value of it: `any`, `unknown` or `object` (also with null). */
  protected saysNothing(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    return !!(this.constraintOf(this.withoutNull(type)).flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive));
  }

  /** A union without its `null` and `undefined` (`object | null`); any other type as it is (not `unknown` made `{}`). */
  protected withoutNull(type: Sync.Type): Sync.Type {
    return type.flags & this.host.backend.sync.TypeFlags.Union ? this.withoutNullishType(type) : type;
  }

  /**
   * `cache.set(todo.id, todo)`, `seen.add(todo)`, `rows.push(todo)` into a Map, Set or list of the language whose values
   * are typed so they say nothing of what is read of them (`Map<string, unknown>`, `object[]`, `Set<any>`): handed to
   * `sink` as a place typed so, as a member of that type is. A container this module makes and fills is followed instead
   * (see `withFills`). A key, and what a WeakSet holds, are compared, not read.
   */
  protected putIntoContainer(call: Ast.CallExpression | Ast.NewExpression): void {
    if (call.kind === this.kind.CallExpression && this.mergesOnto(call as Ast.CallExpression)) {
      this.assignOnto(call as Ast.CallExpression);
      return;
    }
    // lodash's `fill(rows, todo)` puts it into a list that is there already, as `rows.fill(todo)` does. (Into one made in
    // the call, `fill(Array(3), todo)`: read of what it gives back.)
    if (call.kind === this.kind.CallExpression && call.arguments && call.arguments.length > 1 && this.chainStart(call.arguments[0]!).kind === this.kind.Identifier &&
      this.lodashCall(call as Ast.CallExpression) === 'fill' && this.holdsData(call.arguments[1]!)) {
      this.reportPutElsewhere(call.arguments[1]!, call.arguments[0]!, this.shortText(call));
      return;
    }
    if (call.kind === this.kind.NewExpression) {
      // `new Map<string, unknown>([[todo.id, todo]])`, `new Set<object>(todos)`, `new Map<object, number>([[todo, 1]])`:
      // what it is made with is put in. (A WeakMap's keys cannot be listed: only its values are read back.)
      if (!call.arguments?.length || !/^(Weak)?Map$|^Set$/.test(this.text(this.skipOuter(call.expression)))) return;
      const made = this.withoutNull(this.typeAt(call));
      const name = made.getSymbol()?.name ?? '';
      const held = this.facts.typeArguments(made);
      const slots = name === 'Map' ? [0, 1] : name === 'WeakMap' ? [1] : name === 'Set' ? [0] : [];
      const given = call.arguments?.[0];
      const loose = slots.filter((at) => !!held[at] && this.saysNothing(held[at]!));
      if (!given || !loose.length || !(this.carriedAt(given).length || this.mayHoldSchema(given))) return;
      for (const at of loose) {
        const slot = held[at]!;
        const what = name === 'Map' && at === 0 ? `a Map of keys typed ${this.checker.typeToString(slot)}` : `a ${name} of values typed ${this.checker.typeToString(slot)}`;
        for (const value of this.valuesMadeWith(call, name === 'Set' ? undefined : at)) {
          this.putLoosely.add(keyOf(value));
          this.sink(value, slot, what);
        }
      }
      return;
    }
    const member = this.calleeMember(call.expression);
    const method = member?.name;
    if (member && (method === 'call' || method === 'apply')) {
      if (this.isReflect(member.receiver)) {
        // `Reflect.apply(Array.prototype.push, rows, [todo])`
        const [run, into, ...given] = call.arguments;
        const put = run && into && this.mayFill(run) && !this.heldFiller(run) && this.isContainerType(this.typeAt(into)) ? given.find((each) => this.holdsData(each)) : undefined;
        if (put) this.reportPutElsewhere(put, into!, this.shortText(call));
        return;
      }
      // `Array.prototype.push.call(rows, todo)`, `push.call(rows, todo)` of `const { push } = Array.prototype`.
      const [into, ...given] = call.arguments;
      const held = () => given.find((each) => this.holdsData(this.spreadOperand(each)));
      if (into && this.mayFill(member.receiver) && this.isContainerType(this.typeAt(into))) {
        const put = held();
        if (put) this.reportPutElsewhere(this.spreadOperand(put), into, this.shortText(call));
        return;
      }
      // `add.call(undefined, rows, todo)` of a function that puts what it is given into a list it is given.
      if (method === 'call' && given.length > 1) {
        const list = given.find((each, index) => this.isContainerType(this.typeAt(each)) && this.functionsRun(member.receiver).fns.some((fn) => this.putsOf(fn, index).length > 0));
        const put = list && given.find((each) => !same(each, list) && this.holdsData(this.spreadOperand(each)));
        if (put) this.reportPutElsewhere(this.spreadOperand(put), list!, this.shortText(call));
      }
      return;
    }
    if (member && (method === 'set' || method === 'defineProperty') && this.isReflect(member.receiver)) {
      // `Reflect.set(rows, 1, todo)`
      const [into, , put] = call.arguments;
      if (into && put && this.isContainerType(this.typeAt(into)) && this.holdsData(put)) this.reportPutElsewhere(put, into, this.shortText(call));
      return;
    }
    if (!member || !method || !FILLERS.has(method) || !call.arguments.length) return;
    // `rows.set(todo, true)` on a Map of keys typed loosely: the key is put in, and read back by `keys()`, `entries()`,
    // `forEach` or iteration (not a WeakMap's, which cannot be listed).
    if (method === 'set' && call.arguments.length > 1 && this.carriedAt(call.arguments[0]!).length) this.putKey(call as Ast.CallExpression, member.receiver);
    // (Only data that the query has: asked first, before the checker is asked anything.)
    const puts = method === 'set' ? call.arguments.slice(1, 2) : method === 'splice' ? call.arguments.slice(2) : method === 'fill' ? call.arguments.slice(0, 1) : call.arguments;
    const carried = puts.some((put) => this.carriedAt(this.spreadOperand(put)).length);
    if (!carried && !puts.some((put) => this.holdsData(this.spreadOperand(put)))) return;
    if (carried && this.putIntoParameter(call as Ast.CallExpression, member, method)) return;
    const receiver = this.withoutNull(this.typeAt(member.receiver));
    const name = receiver.getSymbol()?.name ?? '';
    const held = this.facts.typeArguments(receiver);
    const list = this.facts.isArray(receiver) && name === 'Array';
    const slot = list && method !== 'set' && method !== 'add' ? held[0]
      : /^(Weak)?Map$/.test(name) && method === 'set' ? held[1]
      : name === 'Set' && method === 'add' ? held[0] : undefined;
    if (!slot || !this.saysNothing(slot)) {
      // (A Map of records of unknown, `Map<string, Record<string, unknown>>`: said as data handed to a type that reads any key.)
      if (!slot || this.facts.carried(slot).length || this.heldTypenames(slot).length) this.putElsewhere(call as Ast.CallExpression, member.receiver, puts);
      return;
    }
    // Only filled and asked here (`seen.has(todo) || seen.add(todo)`): no value of it is read anywhere.
    if (this.onlyFilledHere(member.receiver)) return;
    const what = `"${this.text(member.receiver)}" holds values typed ${this.checker.typeToString(slot)}`;
    for (const each of puts) {
      // (`kept.push(...todos)`: each of the list.)
      const put = this.spreadOperand(each);
      this.putLoosely.add(keyOf(put));
      this.sink(put, slot, what);
    }
  }

  /** `putIntoContainer` for the key of `set` on a Map (not a WeakMap) whose keys are typed loosely (`Map<object, boolean>`). */
  private putKey(call: Ast.CallExpression, receiver: Ast.Node): void {
    const map = this.withoutNull(this.typeAt(receiver));
    const slot = map.getSymbol()?.name === 'Map' ? this.facts.typeArguments(map)[0] : undefined;
    // (Only asked by key here, `cache.get(todo) ?? cache.set(todo, ...)`: no key of it is listed anywhere.)
    if (!slot || !this.saysNothing(slot) || this.onlyFilledHere(receiver, true)) return;
    const key = call.arguments[0]!;
    this.putLoosely.add(keyOf(key));
    this.sink(key, slot, `"${this.text(receiver)}" holds keys typed ${this.checker.typeToString(slot)}`);
  }

  /**
   * What `new Map(...)` or `new Set(...)` is made with: each value of a list written out (`[[todo.id, todo]]`), or each
   * key (`at` 0), so the advice names it, else the whole list.
   */
  protected valuesMadeWith(made: Ast.NewExpression, at = 1): Ast.Expression[] {
    const k = this.kind;
    const given = made.arguments?.[0];
    if (!given) return [];
    const entries = this.skipOuter(given);
    if (entries.kind !== k.ArrayLiteralExpression) return [given];
    const set = this.text(made.expression) === 'Set';
    return (entries as Ast.ArrayLiteralExpression).elements.flatMap((element) => {
      const entry = this.skipOuter(element);
      const value = !set && entry.kind === k.ArrayLiteralExpression ? (entry as Ast.ArrayLiteralExpression).elements[at] : element;
      return value ? [value] : [];
    });
  }

  /**
   * `items.push(todo)`, `props.items.unshift(todo)`, `byId.set(todo.id, todo)` into a list, Map or Set a component or a
   * hook is given (a prop, a parameter): what reads it is where the caller made it, which the compiler does not follow
   * back to what is put in here, so TACTIQL1007. So too a function of this module, not generic, handed such a list and
   * putting data into it (`addTodo(props.items, todo)`), said at the call. (A list a function is given by the code that
   * made it is followed by the fills, see `withFills`; a generic function's puts are said at its call, `reportEscape`;
   * a reducer's state by the walk of `changeFrom`.)
   */
  private putIntoParameter(call: Ast.CallExpression, member: { receiver: Ast.Node; name?: string }, method: string): boolean {
    const puts = method === 'set' ? call.arguments.slice(1, 2) : method === 'splice' ? call.arguments.slice(2) : method === 'fill' ? call.arguments.slice(0, 1) : call.arguments;
    const put = puts.find((candidate) => this.carriedAt(candidate).length);
    const owner = put && this.namesProp(member.receiver) && this.isContainerType(this.typeAt(member.receiver)) ? this.propRooted(member.receiver) : undefined;
    if (!put || !owner) return false;
    this.reportPutIntoProp(put, owner, this.text(member.receiver), this.shortText(call));
    return true;
  }

  /** `Reflect`, as written. */
  private isReflect(receiver: Ast.Node): boolean {
    const inner = this.skipOuter(receiver);
    return inner.kind === this.kind.Identifier && (inner as Ast.Identifier).text === 'Reflect';
  }

  /** Whether a function named here may be a method that fills a list, Map or Set (`Array.prototype.push`, `push` of `const { push } = Array.prototype`). */
  private mayFill(run: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    const inner = this.skipOuter(run);
    const member = this.calleeMember(inner);
    if (member?.name) return FILLERS.has(member.name);
    if (inner.kind !== k.Identifier || depth > 4) return false;
    const declaration = this.declarationOf(inner);
    if (declaration?.kind === k.BindingElement) {
      const { propertyName, name } = declaration as Ast.BindingElement;
      const taken = this.nameOfProperty((propertyName ?? name) as Ast.PropertyName);
      return !!taken && FILLERS.has(taken);
    }
    const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    return !!initializer && this.mayFill(initializer, depth + 1);
  }

  /** The list, Map or Set of data a filling method is taken off without being called (`rows.push`, handed on or bound). */
  private heldFiller(node: Ast.Node): Ast.Node | undefined {
    const inner = this.skipOuter(node);
    if (inner.kind !== this.kind.PropertyAccessExpression || !FILLERS.has((inner as Ast.PropertyAccessExpression).name.text)) return undefined;
    const receiver = (inner as Ast.PropertyAccessExpression).expression;
    return this.isFillableType(this.typeAt(receiver)) && this.holdsData(receiver) ? receiver : undefined;
  }

  /**
   * Data put into a list, Map or Set some way that names no value at the put: a method taken off it (`rows.push.bind(rows)`,
   * `todos.forEach(seen.add, seen)`) or named by a key, and a loop that assigns each item to a place in it (`for (rows[1] of todos)`).
   */
  protected checkPutsUnseen(): void {
    const { text } = this.sourceFile;
    const methods = /\.\s*(push|unshift|splice|fill|set|add)\b(?!\s*(\(|<|\?\.\s*\())/.test(text);
    const loops = /\bfor\s*(await\s*)?\(\s*(?!const\b|let\b|var\b)[^;]*?\bof\b/.test(text);
    const keyed = /\[[^\]\n]+\]\s*\(/.test(text);
    if (!methods && !loops && !keyed) return;
    const k = this.kind;
    const visit = (node: Ast.Node): void => {
      const by = keyed && node.kind === k.CallExpression ? this.skipOuter((node as Ast.CallExpression).expression) : undefined;
      if (by?.kind === k.ElementAccessExpression) {
        // `rows['push'](todo)`, or by a key that says the method.
        const { expression, argumentExpression } = by as Ast.ElementAccessExpression;
        const key = (this.typeAt(argumentExpression) as Sync.StringLiteralType).value;
        const put = typeof key === 'string' && FILLERS.has(key) && this.isFillableType(this.typeAt(expression))
          ? (node as Ast.CallExpression).arguments.find((each) => this.holdsData(this.spreadOperand(each))) : undefined;
        if (put) this.reportPutElsewhere(this.spreadOperand(put), expression, this.shortText(node));
      }
      if (node.kind === k.PropertyAccessExpression && methods) {
        const up = this.skipOuterUp(node.parent);
        const called = up.kind === k.CallExpression && same(this.skipOuter((up as Ast.CallExpression).expression), node);
        const list = called ? undefined : this.heldFiller(node);
        if (list) {
          const { name } = node as Ast.PropertyAccessExpression;
          const named = this.shortText(this.skipOuter(list));
          const held = [...new Set([...this.carriedAt(list), ...this.heldTypenames(this.typeAt(list))])].join(' | ');
          const given = name.text === 'set' ? 'key, todo' : 'todo';
          this.report('error', codes.slotNotTraceable, node,
            `"${name.text}" is taken off "${named}" here and not called (\`${this.shortText(node)}\`), so what is put into it through that function is not followed: ` +
              `the fields read of the ${held} data in "${named}" would not be fetched for it. Call it where the data is put in, in a function of its own: (${given}) => ${named}.${name.text}(${given}).`,
            { recipe: 'make-new-list' });
        }
      } else if (node.kind === k.ForOfStatement && (node as Ast.ForOfStatement).initializer.kind !== k.VariableDeclarationList) {
        const { initializer, expression } = node as Ast.ForOfStatement;
        const place = this.placeIn(initializer);
        if (place && this.holdsData(expression)) this.reportPutElsewhere(expression, (place as Ast.PropertyAccessExpression).expression, `for (${this.shortText(initializer)} of ${this.shortText(expression)})`);
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
  }

  /** The reads of this module through the props of a JSX element, which React types `any` (see `element-props.ts`). */
  private readsOfElements(): readonly ElementPropRead[] {
    return this.elementReads ??= elementPropReads(this.sourceFile, this.kind, (node) => {
      const type = this.withoutNullish(this.typeAt(node));
      const props = this.facts.propertyType(type, 'props');
      return !!props && !!(props.flags & this.host.backend.sync.TypeFlags.Any) && !!this.facts.propertySymbol(type, 'type') && !!this.facts.propertySymbol(type, 'key');
    });
  }

  readsElementProps(): boolean {
    return this.readsOfElements().length > 0;
  }

  /** The names of the props an element written in this module is given schema data as. */
  dataProps(): ReadonlySet<string> {
    return this.propsOfData ??= dataProps(this.sourceFile, this.kind, (value) => this.holdsData(value));
  }

  /**
   * TACTIQL1001 for data read through an element's props (`tab.props.todo.text`), by the name of a prop some element is
   * given data as: one of this module here, one of another where the whole project is checked (`given`, see `orphanReads`).
   */
  elementPropErrors(given?: ReadonlySet<string>): Diagnostic[] {
    const reads = this.readsOfElements();
    if (!reads.length) return [];
    const own = this.dataProps();
    const said = (names: ReadonlySet<string>, name: string | undefined) => (name === undefined ? names.size > 0 : names.has(name));
    return reads.filter(({ name }) => (given ? !said(own, name) && said(given, name) : said(own, name))).map(({ node, name }) => {
      const text = this.shortText(node);
      return this.diagnostic('error', codes.untraceable, node.getStart(this.sourceFile), node.end,
        `Cannot tell where "${text}" comes from: it is read of the props of a JSX element, which are typed any, and the compiler does not follow them to what the element is given` +
          `${name === undefined ? '' : ` (<... ${name}={...} />)`}, so what is read of it here is not added to the query. ` +
          'Read the data itself: keep it beside the element ({ todo, element: <Tab todo={todo} /> }), or go through the list the elements are made from.',
        { recipe: 'read-beside-the-element' });
    });
  }

  /** The element or member an assignment target sets, itself or in a pattern (`rows[1]`, `[rows[1]]`). */
  private placeIn(target: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    const inner = this.skipOuter(target);
    if (inner.kind === k.ElementAccessExpression || inner.kind === k.PropertyAccessExpression) return inner;
    if (inner.kind !== k.ArrayLiteralExpression && inner.kind !== k.ObjectLiteralExpression) return undefined;
    let found: Ast.Node | undefined;
    inner.forEachChild((child) => {
      found ??= this.placeIn(child.kind === k.PropertyAssignment ? (child as Ast.PropertyAssignment).initializer : child);
    });
    return found;
  }

  /**
   * `sections[0].rows.push(todo)`, `(todos as Todo[]).push(todo)`, `produce(todos, (draft) => { draft.push(todo); })`: data put
   * into a list, Map or Set that something else may read, where the compiler does not follow that read to what is put in
   * (see `fillsFollowed`): TACTIQL1007 at the data.
   */
  private putElsewhere(call: Ast.CallExpression, receiver: Ast.Node, puts: readonly Ast.Node[]): void {
    const put = puts.map((each) => this.spreadOperand(each)).find((each) => this.holdsData(each));
    if (!put || !this.isContainerType(this.typeAt(receiver)) || this.fillsFollowed(receiver)) return;
    this.reportPutElsewhere(put, receiver, this.shortText(call));
  }

  /** Whether a value is schema data, or an object the code makes that holds some (`{ todo, open: false }`). */
  private holdsData(value: Ast.Node): boolean {
    return this.carriedAt(value).length > 0 || this.heldTypenames(this.typeAt(value)).length > 0;
  }

  private reportPutElsewhere(put: Ast.Node, receiver: Ast.Node, how: string): void {
    const list = this.shortText(this.skipOuter(receiver));
    const held = this.carriedAt(put).length ? this.carriedAt(put) : this.heldTypenames(this.typeAt(put));
    const root = this.chainStart(receiver);
    const declared = root.kind === this.kind.Identifier ? this.declarationOf(root)?.getSourceFile() : undefined;
    const [where, advice] = declared && declared !== this.sourceFile
      ? [`which ${basename(declared.fileName)} declares and any module may read`, 'Make it in the function that reads it, or keep ids in it']
      : ['which something else may read, under another name or through an object that holds it', this.isListValue(receiver)
        ? `Make a new list instead ([...${list}, ${this.shortText(put)}]) and read that` : 'Put it into one made in this function and held in a const, and read that'];
    this.report('error', codes.slotNotTraceable, put,
      `${held.join(' | ')} data is put into "${list}" here (\`${how}\`), ${where}: what is read of it there is not followed back to what is put in, ` +
        `so its fields would not be fetched. ${advice}.`,
      { recipe: 'make-new-list' });
  }

  /**
   * Whether what is put into a container is followed to everything that reads it: one this code makes and holds by a name
   * (`const rows = todos.filter(...)`, see `withFills`), a member of an object made there (`acc.open`), a list kept in one
   * (`byKind.get(key)!`), the accumulator of a `reduce`, or what a function of this module is given (its calls are checked,
   * see `handedPropList`). `within`: only what is made in that function, for what it returns.
   */
  private fillsFollowed(node: Ast.Node, within?: FnNode, depth = 0): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    if (depth > 8) return false;
    if (depth === 0 && this.ofReducer(inner)) return true;
    const on = (next: Ast.Node, fn = within) => this.fillsFollowed(next, fn, depth + 1);
    if (this.isContainer(inner)) return true;
    switch (inner.kind) {
      case k.ConditionalExpression:
        return on((inner as Ast.ConditionalExpression).whenTrue) && on((inner as Ast.ConditionalExpression).whenFalse);
      case k.BinaryExpression: {
        // `m.get(key) ?? []`, `(byKind[key] ??= [])`.
        const { left, right, operatorToken } = inner as Ast.BinaryExpression;
        if (operatorToken.kind === k.CommaToken) return on(right);
        return on(left) && (on(right) || this.isAssignment(inner));
      }
      case k.ElementAccessExpression: {
        const { expression } = inner as Ast.ElementAccessExpression;
        return this.heldInHook(inner) || this.madeMember(expression) || (this.ownLists(expression) && on(expression));
      }
      case k.PropertyAccessExpression: {
        const { expression, name } = inner as Ast.PropertyAccessExpression;
        const holder = this.skipOuter(expression);
        // (A ref's, a state's or a reducer's: said where it is read, TACTIQL1001. An object of a class: so too.)
        return holder.kind === k.ThisKeyword || this.heldInHook(holder) || this.madeMember(holder, name.text) ||
          // `(byKind.open ??= []).push(todo)` of a record.
          (this.isRecordType(this.typeAt(holder)) && on(holder));
      }
      case k.CallExpression: {
        const member = this.calleeMember((inner as Ast.CallExpression).expression);
        if (member?.name === 'get') return this.ownLists(member.receiver) && on(member.receiver);
        const memo = this.hookName((inner as Ast.CallExpression).expression) === 'useMemo' ? (inner as Ast.CallExpression).arguments[0] : undefined;
        const callee = this.skipOuter(memo ?? (inner as Ast.CallExpression).expression);
        const fn = this.isFunctionLiteral(callee) ? callee as FnNode : this.ownFunction(callee);
        const returned = fn && this.returnsOf(fn);
        return !!returned?.length && returned.every((each) => on(each, fn));
      }
      case k.Identifier: {
        const declaration = this.declarationOf(inner);
        if (!declaration || declaration.getSourceFile() !== this.sourceFile) return false;
        if (declaration.kind === k.Parameter && this.keptFrom(inner, declaration.parent!)) return false;
        if (within && !(declaration.pos >= within.pos && declaration.end <= within.end)) return false;
        return this.fillsFollowedOf(declaration, on);
      }
      default:
        return false;
    }
  }

  /**
   * Whether a member of an object is a list made where the object is: `acc.open`, `acc[done ? 'done' : 'open']` of
   * `const acc = { open: [], done: [] }`, or of the object a `reduce` starts from. Without a name, each list of it.
   */
  private madeMember(holder: Ast.Node, name?: string): boolean {
    const k = this.kind;
    const inner = this.skipOuter(holder);
    const declaration = inner.kind === k.Identifier ? this.declarationOf(inner) : undefined;
    if (declaration?.getSourceFile() !== this.sourceFile) return false;
    const start = declaration.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer
      : declaration.kind === k.Parameter && this.isReduceAccumulator(declaration as Ast.ParameterDeclaration, true)
        ? (this.skipOuterUp(declaration.parent!.parent) as Ast.CallExpression).arguments[1] : undefined;
    const literal = start && this.skipOuter(start);
    if (literal?.kind !== k.ObjectLiteralExpression || !(literal as Ast.ObjectLiteralExpression).properties.length) return false;
    // (`{ open }` of `const open = []`: under the name it has there, see `fillsOf`.)
    const made = (property: Ast.Node) => property.kind === k.ShorthandPropertyAssignment ||
      (property.kind === k.PropertyAssignment && this.isContainer((property as Ast.PropertyAssignment).initializer));
    const members = (literal as Ast.ObjectLiteralExpression).properties.filter((each) => each.kind === k.SpreadAssignment || name === undefined || this.nameOfProperty(each.name) === name);
    return members.length > 0 && members.every(made);
  }

  /** Whether the lists in a container are made there (`[[...open], []]`), none another name holds too (`[open, done]`), whose reads are its own. */
  private ownLists(container: Ast.Node): boolean {
    const k = this.kind;
    let made = this.skipOuter(container);
    if (made.kind === k.Identifier) {
      const declaration = this.declarationOf(made);
      if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== this.sourceFile || !(declaration as Ast.VariableDeclaration).initializer) return true;
      made = this.skipOuter((declaration as Ast.VariableDeclaration).initializer!);
    }
    const own = (node: Ast.Node): boolean => {
      const inner = this.skipOuter(node);
      if (inner.kind === k.ArrayLiteralExpression) return (inner as Ast.ArrayLiteralExpression).elements.every(own);
      // (`new Map(kept)`: the lists of `kept`, filled through either, see `fillsOf`.)
      if (inner.kind === k.NewExpression) return ((inner as Ast.NewExpression).arguments ?? []).every((each) => this.skipOuter(each).kind === k.Identifier || own(each));
      return inner.kind !== k.Identifier || !this.isContainerType(this.typeAt(inner));
    };
    return (made.kind !== k.ArrayLiteralExpression && made.kind !== k.NewExpression) || own(made);
  }

  /** `fillsFollowed` for what a name is declared as. */
  private fillsFollowedOf(declaration: Ast.Node, on: (next: Ast.Node, within?: FnNode) => boolean): boolean {
    const k = this.kind;
    if (declaration.kind === k.VariableDeclaration) {
      const { initializer, parent } = declaration as Ast.VariableDeclaration;
      // `for (const list of byKind.values()) list.push(todo)`
      if (parent?.parent?.kind === k.ForOfStatement) return this.takenOutOf((parent.parent as Ast.ForOfStatement).expression, on);
      const written = this.writesOf((declaration as Ast.VariableDeclaration).name);
      return (!initializer || this.isNullish(initializer) || this.heldInHook(initializer) || on(initializer)) &&
        written.every((write) => write.kind === 'other' || (write.kind === 'value' && on(write.node)));
    }
    if (declaration.kind === k.BindingElement) {
      let at: Ast.Node = declaration;
      while (at.kind === k.BindingElement) at = at.parent!.parent!;
      if (at.kind === k.Parameter) return this.parameterFollowed(at as Ast.ParameterDeclaration, on, true);
      if (at.parent?.parent?.kind === k.ForOfStatement) return this.takenOutOf((at.parent.parent as Ast.ForOfStatement).expression, on);
      const source = (at as Ast.VariableDeclaration).initializer;
      if (!source) return false;
      if (this.heldInHook(source)) return true;
      const made = this.skipOuter(source);
      // `const [open, done] = [todos.filter(...), []]`: each list is made there.
      if (made.kind === k.ArrayLiteralExpression) return (made as Ast.ArrayLiteralExpression).elements.every((each) => this.isContainer(each));
      const fn = made.kind === k.CallExpression ? this.ownFunction((made as Ast.CallExpression).expression) : undefined;
      const returned = fn && this.returnsOf(fn).map((each) => this.skipOuter(each));
      return !!returned?.length && returned.every((each) => each.kind === k.ArrayLiteralExpression
        ? (each as Ast.ArrayLiteralExpression).elements.every((item) => on(item, fn))
        : each.kind === k.ObjectLiteralExpression && (each as Ast.ObjectLiteralExpression).properties.every((property) =>
          property.kind === k.PropertyAssignment ? !this.isContainerType(this.typeAt((property as Ast.PropertyAssignment).initializer)) || on((property as Ast.PropertyAssignment).initializer, fn)
            : property.kind === k.ShorthandPropertyAssignment && (!this.isContainerType(this.typeAt(property.name!)) || on(property.name!, fn))));
    }
    return declaration.kind === k.Parameter && this.parameterFollowed(declaration as Ast.ParameterDeclaration, on, false);
  }

  /** Whether a list is a part of what a `useReducer` hands its reducer (its state, an action), under any name: `changeFrom` says what is put into it. */
  protected ofReducer(value: Ast.Node): boolean {
    for (let at = value.parent; at; at = at.parent) if (this.isFnNode(at) && this.reducerSite(at as FnNode)) return true;
    return false;
  }

  /** What a chain of members starts at (`state` of `state.groups[0].rows`). */
  protected chainStart(value: Ast.Node): Ast.Node {
    const k = this.kind;
    let root = this.skipOuter(value);
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    return root;
  }

  /**
   * Whether a value is what a hook keeps across renders (a ref, a state): what is put into it is said where it is read
   * (TACTIQL1001). Not what a context gives: its readers are followed to what its providers are given, and a list one of
   * them puts data into (`useContext(Rows).push(todo)`) is the others' too.
   */
  private heldInHook(value: Ast.Node): boolean {
    const k = this.kind;
    let root = this.chainStart(value);
    if (root.kind === k.Identifier) {
      let declaration: Ast.Node | undefined = this.declarationOf(root);
      while (declaration?.kind === k.BindingElement) declaration = declaration.parent?.parent;
      const initializer = declaration?.kind === k.VariableDeclaration && declaration.getSourceFile() === this.sourceFile ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (!initializer) return false;
      root = this.chainStart(initializer);
    }
    const hook = root.kind === k.CallExpression ? this.stateHook((root as Ast.CallExpression).expression) : undefined;
    return !!hook && hook !== 'useContext';
  }

  /** Whether a use of a parameter is in a function its own function keeps or hands out (`return { add(todo) { rows.push(todo); } }`), not a callback a call there runs. */
  private keptFrom(use: Ast.Node, owner: Ast.Node): boolean {
    for (let at = use.parent; at && !same(at, owner); at = at.parent) {
      if (this.isFnNode(at) && this.skipOuterUp(at.parent).kind !== this.kind.CallExpression) return true;
    }
    return false;
  }

  /** The lists a loop or a callback takes out of a container: the container's own (see `takenOut`). */
  private takenOutOf(node: Ast.Node, on: (next: Ast.Node) => boolean): boolean {
    const inner = this.skipOuter(node);
    const member = inner.kind === this.kind.CallExpression ? this.calleeMember((inner as Ast.CallExpression).expression) : undefined;
    if (!member?.name) return this.ownLists(inner) && on(inner);
    if (this.text(member.receiver) === 'Object' && (member.name === 'values' || member.name === 'entries')) return on((inner as Ast.CallExpression).arguments[0]!);
    return SAME_ITEMS.has(member.name) && on(member.receiver);
  }

  private parameterFollowed(parameter: Ast.ParameterDeclaration, on: (next: Ast.Node) => boolean, taken: boolean): boolean {
    const k = this.kind;
    const fn = parameter.parent;
    if (!fn || !this.isFnNode(fn)) return false;
    if (this.isReduceAccumulator(parameter)) return true;
    const around = this.skipOuterUp(fn.parent);
    if ((fn.kind === k.ArrowFunction || fn.kind === k.FunctionExpression) && around.kind === k.CallExpression) {
      // `byKind.forEach((list) => list.push(todo))`
      const member = this.calleeMember((around as Ast.CallExpression).expression);
      return !!member?.name && ITEM_CALLBACKS.has(member.name) && same(fn.parameters[0], parameter) && this.isContainerType(this.typeAt(member.receiver)) &&
        this.takenOutOf(member.receiver, on);
    }
    // A function of this module given the list itself: what its calls give it is checked there. One given an object that
    // holds the list (`function add({ rows }, todo)`) is not followed.
    return !taken && parameter.name.kind === k.Identifier && !!this.functionName(fn as FnNode);
  }

  /**
   * `addTodo(props.items, todo)`, `addTodo(todos as Todo[], todo)`: a function of the project, not generic, that puts data
   * into the list it is given there, where that is a prop or a list something else may read (see `fillsFollowed`).
   */
  protected handedPropList(call: Ast.CallExpression): void {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.Identifier || !call.arguments.length) return;
    const name = (callee as Ast.Identifier).text;
    const own = this.fillingFunctions().has(name);
    // (Another module's function: only where it is handed a list of data that can be filled and is not made here.)
    if (!own && !this.importedFrom(name)) return;
    const loose = own ? call.arguments : call.arguments.filter((argument) => this.listLike(argument) && this.isFillableType(this.typeAt(argument)) &&
      this.carriedAt(argument).length > 0 && (!this.fillsFollowed(argument) || (this.isContainer(argument) && this.holdsData(call))));
    if (!loose.length) return;
    const fn = own ? this.ownFunction(call.expression) : this.calleeBodies(call)[0];
    if (!fn?.body || fn.typeParameters?.length) return;
    for (const [index, argument] of call.arguments.entries()) {
      const parameter = fn.parameters[index];
      if (!loose.includes(argument) || !parameter || parameter.name.kind !== k.Identifier || parameter.dotDotDotToken || !this.isContainerType(this.typeAt(argument))) continue;
      const prop = own && this.namesProp(argument) && !!this.propRooted(argument);
      // (A list made in the call itself and given back, `const all = add([...todos], extra)`: no name holds it to follow.)
      const unnamed = this.isContainer(argument) && this.holdsData(call);
      if (!prop && own && !unnamed && this.fillsFollowed(argument)) continue;
      const found = this.putsInto(fn, parameter).find((put) => own ? put.arguments.some((value) => this.holdsData(this.spreadOperand(value))) : put.arguments.length);
      if (!found) continue;
      if (prop) this.reportPutIntoProp(argument, fn, this.text(argument), this.shortText(found));
      else this.reportPutElsewhere(argument, argument, `${this.shortText(found)}\` in \`${name}`);
    }
  }

  /** By the syntax alone: whether an argument may name a list (`rows`, `todos as Todo[]`, `props.rows`, `getRows()`). */
  private listLike(node: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    return [k.Identifier, k.PropertyAccessExpression, k.ElementAccessExpression, k.CallExpression].includes(inner.kind);
  }

  /** The names of the functions of this module that put something into a parameter of theirs, by the syntax alone. */
  private fillingFunctions(): ReadonlySet<string> {
    if (this.fillers) return this.fillers;
    const k = this.kind;
    const found = new Set<string>();
    this.fillers = found;
    if (this.sourceFile.text.search(FILLER_CALLS) < 0) return found;
    const visit = (node: Ast.Node): void => {
      const into = node.kind === k.CallExpression ? this.calleeMember((node as Ast.CallExpression).expression) : undefined;
      const receiver = into?.name && FILLERS.has(into.name) ? this.skipOuter(into.receiver) : undefined;
      if (receiver?.kind === k.Identifier) {
        const { text } = receiver as Ast.Identifier;
        for (let at = node.parent; at; at = at.parent) {
          if (!this.isFnNode(at) || !(at as FnNode).parameters.some((parameter) => parameter.name.kind === k.Identifier && (parameter.name as Ast.Identifier).text === text)) continue;
          const name = this.functionName(at as FnNode);
          if (name) found.add(name);
          break;
        }
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    return found;
  }

  /** The calls in a function that put something into the container a parameter of it is (`list.push(todo)`). */
  private putsInto(fn: FnNode, parameter: Ast.ParameterDeclaration): Ast.CallExpression[] {
    const k = this.kind;
    const { text } = parameter.name as Ast.Identifier;
    const found: Ast.CallExpression[] = [];
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.CallExpression) {
        const into = this.calleeMember((node as Ast.CallExpression).expression);
        const receiver = into?.name && FILLERS.has(into.name) ? this.skipOuter(into.receiver) : undefined;
        if (receiver?.kind === k.Identifier && (receiver as Ast.Identifier).text === text && same(this.declarationOf(receiver), parameter)) found.push(node as Ast.CallExpression);
      }
      node.forEachChild(visit);
    };
    visit(fn.body!);
    return found;
  }

  private reportPutIntoProp(at: Ast.Node, fn: FnNode | undefined, list: string, put: string): void {
    const owner = (fn && this.functionName(fn)) ?? 'this function';
    this.report('error', codes.slotNotTraceable, at,
      `"${owner}" puts data into "${list}" (\`${put}\`), a list its caller passes in: what reads it is where the caller made it, ` +
        'which the compiler does not follow back to what is put in here, so its fields are not fetched. Take a function that adds it where ' +
        'the list is made instead (`onAdd={(todo) => setItems([...items, todo])}` in the caller), or keep the id.',
      { recipe: 'add-where-made' });
  }

  /** The function of this module a callee names: a function declaration, or a `const` of a function written out. */
  private ownFunction(callee: Ast.Node): FnNode | undefined {
    const k = this.kind;
    const inner = this.skipOuter(callee);
    if (inner.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(inner);
    if (declaration?.getSourceFile() !== this.sourceFile) return undefined;
    if (declaration.kind === k.FunctionDeclaration) return declaration as FnNode;
    const initializer = declaration.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    return initializer && this.isFunctionLiteral(this.skipOuter(initializer)) ? this.skipOuter(initializer) as FnNode : undefined;
  }

  /**
   * By the syntax alone, before the checker is asked: whether a value names (`items`, `props.items`) a parameter of the
   * component or hook it is written in, not hidden by a parameter of a function between.
   */
  private namesProp(value: Ast.Node): boolean {
    const k = this.kind;
    let root = this.skipOuter(value);
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    if (root.kind !== k.Identifier) return false;
    const text = (root as Ast.Identifier).text;
    const binds = (name: Ast.Node | undefined): boolean => !name ? false : name.kind === k.Identifier ? (name as Ast.Identifier).text === text
      : (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) &&
        (name as Ast.ObjectBindingPattern).elements.some((element) => element.kind === k.BindingElement && binds((element as Ast.BindingElement).name));
    for (let at = root.parent; at; at = at.parent) {
      if (!this.isFnNode(at)) continue;
      if ((at as FnNode).parameters.some((parameter) => binds(parameter.name))) return /^(?:[A-Z]|use[A-Z])/.test(this.functionName(at as FnNode) ?? '');
    }
    return false;
  }

  /**
   * Whether a value is a parameter of a component or a hook of this module, or a part of one (`items` of `({ items })`,
   * `props.items`): what its caller passes in, by a prop or an argument.
   */
  private propRooted(value: Ast.Node): FnNode | undefined {
    const k = this.kind;
    let root = this.skipOuter(value);
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    if (root.kind !== k.Identifier) return undefined;
    let parameter: Ast.Node | undefined = this.declarationOf(root);
    if (parameter?.getSourceFile() !== this.sourceFile) return undefined;
    while (parameter && parameter.kind === k.BindingElement) parameter = parameter.parent?.parent;
    const fn = parameter?.kind === k.Parameter ? parameter.parent : undefined;
    if (!fn || !this.isFnNode(fn)) return undefined;
    // (A callback written where it is passed gets what that call gives it.)
    const around = this.skipOuterUp(fn.parent);
    if ((fn.kind === k.ArrowFunction || fn.kind === k.FunctionExpression) && (around.kind === k.CallExpression || around.kind === k.NewExpression ||
        around.kind === k.JsxExpression)) return undefined;
    return /^(?:[A-Z]|use[A-Z])/.test(this.functionName(fn) ?? '') ? fn : undefined;
  }

  private spreadOperand(node: Ast.Node): Ast.Node {
    return node.kind === this.kind.SpreadElement ? (node as Ast.SpreadElement).expression : node;
  }

  /**
   * Whether a container typed loosely (a Map, Set or list of any, unknown or object) is one no value is read out of: a
   * `const` or `let` of this module, not exported, made there (`new Set()`, `[]`, `{ cache: new Map() }`), each use of
   * which, through the same members as `receiver`, puts into it or asks it without taking a value out (`has`, `delete`,
   * `clear`, `size`, `length`; with `keys`, `get` too). A value read out of it (`get`, iteration, an index, it handed on or exported) is typed
   * so that nothing says what is read of it, so the compiler cannot follow that read to what is put in.
   */
  private onlyFilledHere(receiver: Ast.Node, keys = false): boolean {
    const k = this.kind;
    const path: string[] = [];
    let root = this.skipOuter(receiver);
    while (root.kind === k.PropertyAccessExpression) {
      path.unshift((root as Ast.PropertyAccessExpression).name.text);
      root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    }
    if (root.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(root);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== this.sourceFile) return false;
    const variable = declaration as Ast.VariableDeclaration;
    const statement = variable.parent?.parent;
    if (variable.name.kind !== k.Identifier || !variable.initializer ||
        (statement?.kind === k.VariableStatement && (statement as Ast.VariableStatement).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) ||
        !(this.isContainer(variable.initializer) || this.skipOuter(variable.initializer).kind === k.ObjectLiteralExpression)) return false;
    const symbol = this.checker.getSymbolAtLocation(variable.name);
    if (!symbol) return false;
    // (For its keys, `get` gives a value out, not a key.)
    const asks = new Set(['push', 'unshift', 'splice', 'fill', 'set', 'add', 'has', 'delete', 'clear', ...keys ? ['get'] : []]);
    for (const handle of this.referencesTo(symbol)) {
      const reference = handle.resolve();
      if (!reference || same(reference, variable.name)) continue;
      let at: Ast.Node = reference;
      for (const step of path) {
        const access = this.skipOuterUp(at.parent);
        if (access.kind !== k.PropertyAccessExpression || (access as Ast.PropertyAccessExpression).name.text !== step) return false;
        at = access;
      }
      let outer = at;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      const access = outer.parent;
      if (access?.kind !== k.PropertyAccessExpression || !same((access as Ast.PropertyAccessExpression).expression, outer)) return false;
      const name = (access as Ast.PropertyAccessExpression).name.text;
      if (name === 'size' || name === 'length') continue;
      const call = access.parent;
      if (!asks.has(name) || call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, access)) return false;
    }
    return true;
  }
}
