/**
 * Whether a list or object of functions stays as it is written: assignments, calls that write through a parameter, and
 * uses the compiler cannot read (`unreadUse`).
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast } from '../../checker/backend.ts';
import { ARRAY_MUTATORS, ARRAY_READS, ITEM_RESULTS, OBJECT_MUTATORS, REFLECT_MUTATORS } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { ReturnedItems } from './returned-items.ts';

/** One walk of `unreadUse`: how far it is from where it started, and the uses it has seen. */
interface UnreadWalk {
  readonly depth: number;
  readonly seen: Set<string>;
}

export abstract class ListWrites extends ReturnedItems {
  /** Declarations whose uses are being checked for writes in this module (see `listWrite`). */
  private checkingListWrites = new Set<string>();
  /** The expressions of this module that name a module-level variable of the project (in `PickedValues`). */
  protected abstract namesOf(variable: Ast.VariableDeclaration): Ast.Node[] | undefined;

  /** Whether a `const` list may get other elements in this module (see `listWrite`). */
  protected mutatedList(variable: Ast.VariableDeclaration): boolean {
    return !!this.listWrite(variable);
  }

  /**
   * Where code of this module may change what a `const` list or object holds, or what
   * its items hold: a method that adds to it (`columns.push(...)`), an assignment,
   * update or `delete` on a path from it (`columns[0] = ...`, `columns[0].cell = ...`),
   * a built-in that changes its argument (`Object.assign(columns[0], ...)`), or a second
   * name for it or an item (`more = columns`, `let more = columns`), through which any of
   * those may happen out of sight. A `const` of this module that names it or its items
   * (`const more = columns`, `const [head] = columns`) is followed: what changes through
   * it is counted. Handing it to a function is not counted (a parameter typed `readonly`
   * cannot add to it).
   */
  protected listWrite(variable: Ast.VariableDeclaration): Ast.Node | undefined {
    // A callback in an object can return that object or one of its members. Finding
    // where it is passed asks about the same declaration again. Until we have checked
    // every use, treat it as a value that may change.
    const key = keyOf(variable);
    if (this.checkingListWrites.has(key)) return variable;
    this.checkingListWrites.add(key);
    try {
      const references = this.namesOf(variable);
      return references ? this.writeThrough(references, 0) : variable;
    } finally {
      this.checkingListWrites.delete(key);
    }
  }

  /**
   * Where code of this module writes into a `const` list or object, or into its items: an
   * assignment, update or `delete` on a path from it (`cells.done = ...`), a method that adds
   * to it, a built-in that changes its argument, or a second name for it that is assigned
   * (followed through `const` names). Unlike `listWrite`, a use the compiler does not
   * recognise as a read (handing it on in an object, returning it) is no write: for what a
   * property of it holds (`propertyValues`), where what is handed on is checked where it lands.
   * With `own`, not a member written right on one of its names or a built-in's write onto it
   * (`r.render = f`, `Object.setPrototypeOf(r, P)`): what `writtenMembers` follows for the binding.
   */
  protected assignedWrite(variable: Ast.VariableDeclaration, own = false): Ast.Node | undefined {
    const references = this.namesOf(variable);
    return references ? this.assignedThrough(references, 0, own) : variable;
  }

  /**
   * Whether a call of the project may write into what it is passed at `index`: a function it runs writes through that
   * parameter (`held.read = ...`), or it runs a value the compiler cannot follow to each function. Not a library's.
   */
  protected writesThrough(call: Ast.CallExpression | Ast.NewExpression, index: number): boolean {
    if ((call.arguments ?? []).slice(0, index).some((arg) => arg.kind === this.kind.SpreadElement) || this.isExternalCallLike(call)) return false;
    const bodies = this.calleeBodies(call);
    return !bodies.length || bodies.some((fn) => this.host.fieldWritesFor(fn).writes.some((write) =>
      write.target && 'param' in write.target && (write.target.param === index || (!!write.target.rest && write.target.param <= index))));
  }

  /** `assignedWrite` through the given names of a list or object. */
  private assignedThrough(references: readonly Ast.Node[], depth: number, own = false): Ast.Node | undefined {
    const k = this.kind;
    for (const reference of references) {
      // Up through the access chain that starts at the reference (`columns[0].cell`).
      let node: Ast.Node = reference;
      for (;;) {
        while (node.parent && this.isWrapper(node.parent)) node = node.parent;
        const parent = node.parent;
        if (!parent) break;
        if ((parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) && same((parent as Ast.PropertyAccessExpression).expression, node)) {
          // `columns.push(...)`
          if (parent.kind === k.PropertyAccessExpression && ARRAY_MUTATORS.has((parent as Ast.PropertyAccessExpression).name.text) &&
              parent.parent?.kind === k.CallExpression && same((parent.parent as Ast.CallExpression).expression, parent)) return parent.parent;
          node = parent;
          continue;
        }
        break;
      }
      const parent = node.parent;
      if (!parent) continue;
      if (this.isAssignment(parent) && same(parent.left, node) && !same(node, reference)) {
        if (own && (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) &&
            same(this.skipOuter((node as Ast.PropertyAccessExpression).expression), reference)) continue;
        return parent;
      }
      if ((parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression || parent.kind === k.DeleteExpression) && !same(node, reference)) {
        const operator = (parent as Ast.PrefixUnaryExpression).operator;
        if (parent.kind === k.DeleteExpression || operator === k.PlusPlusToken || operator === k.MinusMinusToken) return parent;
      }
      // `Object.assign(columns[0], ...)`, `Reflect.set(columns, ...)`
      if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node)) {
        if (own && same(node, reference) && this.builtinMemberWrites(parent as Ast.CallExpression).length) continue;
        const member = this.calleeMember((parent as Ast.CallExpression).expression);
        const owner = member?.receiver && this.skipOuter(member.receiver);
        const builtin = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
        if (member?.name && ((builtin === 'Object' && OBJECT_MUTATORS.has(member.name)) || (builtin === 'Reflect' && REFLECT_MUTATORS.has(member.name)))) return parent;
      }
      // `setDone(box)` of a function of the project that writes through that parameter (`held.read = ...`), or of a
      // value the compiler cannot follow to each function it may be.
      if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && !same((parent as Ast.CallExpression).expression, node)) {
        const call = parent as Ast.CallExpression;
        const index = (call.arguments ?? []).findIndex((arg) => same(arg, node));
        if (index >= 0 && this.writesThrough(call, index)) return parent;
      }
      // A second name for it, or for one of its items.
      const whole = same(node, reference) || node.kind === k.ElementAccessExpression;
      if (whole && parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node)) {
        const names = depth < 4 && this.isConstName((parent as Ast.VariableDeclaration).name) ? this.namesBound((parent as Ast.VariableDeclaration).name) : undefined;
        const aliases = names?.flatMap((name) => {
          const symbol = this.symbolAt(name);
          return symbol ? this.referencesTo(symbol).flatMap((handle) => {
            const found = handle.resolve();
            return found && !same(found, name) ? [found] : [];
          }) : [];
        });
        const write = aliases ? this.assignedThrough(aliases, depth + 1) : parent;
        if (write) return write;
        continue;
      }
      if (whole && this.isAssignment(parent) && same(parent.right, node)) return parent;
    }
    return undefined;
  }

  /** The expressions a function with a body returns, when every way out of it is a `return` of one. */

  /** `listWrite` through the given names of a list or object. */
  private writeThrough(references: readonly Ast.Node[], depth: number): Ast.Node | undefined {
    const seen = new Set<string>();
    for (const reference of references) {
      const use = this.unreadUse(reference, depth, seen);
      if (use) return use;
    }
    return undefined;
  }

  /**
   * Where a value that is a list or object of functions, one of its items, or holds them
   * (`expression`: a name for it, `columns[0]`, a copy, a callback's parameter) is used
   * other than as a read the compiler recognises: undefined when every use is one. Reads
   * are: reading a member, calling one, an array method that does not change it (its
   * callbacks get the items and what it returns may hold them: both are followed),
   * `for…of` over it, a `const` for it or its items, a conditional, `??` or literal that
   * holds it, a comparison, `typeof`, an export, a library function (what it returns and
   * the parameters of functions given with it are followed), and a parameter of a
   * function of the project or a prop of a component that is itself only read. Anything
   * else may change it out of sight: an assignment, update or `delete` through it, a
   * method that changes it, `Function.prototype.call`, a `let` for it, a `return` of it.
   */
  private unreadUse(expression: Ast.Node, depth: number, seen: Set<string>): Ast.Node | undefined {
    const k = this.kind;
    if (depth > 16) return expression;
    const key = keyOf(expression);
    if (seen.has(key)) return undefined;
    seen.add(key);
    const u: UnreadWalk = { depth, seen };
    let node = expression;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const written = this.writtenAt(node);
    // (Another value given to a name that held it, `column = other`, changes nothing it holds.)
    if (written) return node.kind === k.Identifier ? undefined : written;
    const parent = node.parent;
    if (!parent) return undefined;
    // Calling a function, testing a condition or using a name in a type
    // cannot write to an item. Only ask about the type if the use can pass it on.
    switch (parent.kind) {
      case k.ExpressionStatement:
      case k.ExportSpecifier:
      case k.ExportAssignment:
      case k.TypeQuery:
      case k.TypeOfExpression:
      case k.PrefixUnaryExpression:
      case k.IfStatement:
      case k.WhileStatement:
      case k.DoStatement:
      case k.SwitchStatement:
      case k.CaseClause:
      case k.TemplateSpan:
      case k.ForInStatement:
        return undefined;
      case k.CallExpression:
      case k.NewExpression:
        if (same((parent as Ast.CallExpression).expression, node)) return undefined;
        break;
    }
    // A function or a primitive holds no items to change (`const render = (todo) => ...` handed on).
    if (this.unreadPlain(node)) return undefined;
    switch (parent.kind) {
      case k.PropertyAccessExpression:
      case k.ElementAccessExpression:
        return this.unreadMember(u, node, parent);
      case k.ConditionalExpression:
        return same((parent as Ast.ConditionalExpression).condition, node) ? undefined : this.unreadNext(u, parent);
      case k.BinaryExpression: {
        const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
        if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) return this.unreadNext(u, parent);
        if (operator === k.CommaToken) return same((parent as Ast.BinaryExpression).right, node) ? this.unreadNext(u, parent) : undefined;
        if (this.isAssignment(parent)) return parent;
        return undefined;
      }
      case k.SpreadElement:
        return this.unreadSpread(u, node, parent);
      case k.ArrayLiteralExpression:
      case k.ObjectLiteralExpression:
        return this.unreadNext(u, parent);
      case k.PropertyAssignment:
      case k.ShorthandPropertyAssignment:
        return parent.parent ? this.unreadNext(u, parent.parent) : parent;
      case k.SpreadAssignment: {
        // `{ ...column, id }` copies its members: a copy of functions changes nothing it holds.
        const type = this.withoutNullish(this.typeAt(node));
        const members = this.checker.getPropertiesOfType(type);
        const copiesPlain = members.every((member) => {
          const value = this.withoutNullish(this.checker.getTypeOfSymbolAtLocation(member, node));
          const { TypeFlags } = this.host.backend.sync;
          if (value.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike | TypeFlags.EnumLike)) return true;
          return this.facts.callSignaturesOf(value).length > 0 && !this.checker.getPropertiesOfType(value).length;
        });
        return copiesPlain ? undefined : parent.parent ? this.unreadNext(u, parent.parent) : parent;
      }
      case k.VariableDeclaration: {
        const variable = parent as Ast.VariableDeclaration;
        if (!same(variable.initializer, node)) return undefined;
        return this.isConstName(variable.name) ? this.unreadThrough(u, variable.name) : parent;
      }
      case k.ForOfStatement: {
        const loop = parent as Ast.ForOfStatement;
        if (!same(loop.expression, node)) return undefined;
        const list = loop.initializer;
        if (list.kind !== k.VariableDeclarationList) return parent;
        const declaration = (list as Ast.VariableDeclarationList).declarations[0];
        return declaration ? this.unreadThrough(u, declaration.name) : undefined;
      }
      case k.CallExpression:
      case k.NewExpression:
        return this.unreadArgument(u, node, parent);
      case k.JsxSpreadAttribute: {
        // `<DataGrid {...props} />`: the element's props are a copy of its members. A package's component reads them, as
        // a library function reads its arguments; a project component's use of each is not followed from here.
        const element = parent.parent?.parent;
        if (!element || !(element as Ast.JsxSelfClosingElement).tagName) return parent;
        return this.tagComponent(element as Ast.JsxSelfClosingElement).packaged ? undefined : parent;
      }
      case k.JsxExpression:
        return this.unreadProp(u, node, parent);
      case k.ReturnStatement:
      case k.ArrowFunction:
        return this.unreadReturned(u, parent);
      default:
        return parent;
    }
  }

  /** For `unreadUse`: the next use, one step further from where it started. */
  private unreadNext(u: UnreadWalk, node: Ast.Node): Ast.Node | undefined {
    return this.unreadUse(node, u.depth + 1, u.seen);
  }

  // The names a `const`, a parameter or a loop binds: every reference to each.
  private unreadThrough(u: UnreadWalk, name: Ast.Node): Ast.Node | undefined {
    for (const bound of this.namesBound(name)) {
      const symbol = this.symbolAt(bound);
      if (!symbol) return bound;
      for (const handle of this.referencesTo(symbol, bound.getSourceFile().fileName)) {
        const reference = handle.resolve();
        if (!reference || same(reference, bound)) continue;
        const use = this.unreadNext(u, reference);
        if (use) return use;
      }
    }
    return undefined;
  }

  // What a function is given at `index` (`items`: its array method callback gets items there).
  private unreadParameter(u: UnreadWalk, fn: FnNode, index: number, at: Ast.Node): Ast.Node | undefined {
    const parameter = fn.parameters[index];
    if (!parameter) return fn.parameters.length && fn.parameters[fn.parameters.length - 1]!.dotDotDotToken ? at : undefined;
    if (parameter.dotDotDotToken) return at;
    return this.unreadThrough(u, parameter.name);
  }

  // Functions handed to a call that also gets the value: each may be given it, or its items.
  private unreadCallbacks(u: UnreadWalk, call: Ast.CallExpression, indexes: readonly number[], given?: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    for (const arg of call.arguments) {
      if (arg.kind === k.SpreadElement || (given && same(arg, given))) continue;
      const callable = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(arg))).length > 0;
      if (!callable) continue;
      const fns = this.functionsOf(arg);
      if (!fns.length) return arg;
      for (const fn of fns) {
        for (const index of indexes) {
          const use = this.unreadParameter(u, fn, index, arg);
          if (use) return use;
        }
      }
    }
    return undefined;
  }

  // A value that cannot hold the list or its items: a primitive, or only a function.
  private unreadPlain(node: Ast.Node): boolean {
    if (this.isPrimitiveValue(node)) return true;
    const type = this.withoutNullish(this.typeAt(node));
    return this.facts.callSignaturesOf(type).length > 0 && !this.checker.getPropertiesOfType(type).length;
  }

  /** For `unreadUse`: a member read or called of the value (`columns[0]`, `list.push(x)`, `fns[i](todo)`). */
  private unreadMember(u: UnreadWalk, node: Ast.Node, parent: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    // (Its key: `cells[key]` reads key.)
    if (!same((parent as Ast.PropertyAccessExpression).expression, node)) return undefined;
    const name = this.calleeMember(parent)?.name;
    let outer: Ast.Node = parent;
    while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
    const call = outer.parent?.kind === k.CallExpression && same((outer.parent as Ast.CallExpression).expression, outer) ? outer.parent as Ast.CallExpression : undefined;
    if (name !== undefined && ARRAY_MUTATORS.has(name)) return call ?? parent;
    if (!call) {
      // `columns.at(0)!.cell = other` is written at its member; a member that cannot hold items is a read.
      if (this.writtenAt(outer)) return this.writtenAt(outer);
      return this.unreadPlain(parent) ? undefined : this.unreadNext(u, parent);
    }
    // `fns[0](todo)`, `fns[index]?.(todo)`: an item called, as `for (const fn of fns) fn(todo)` calls each. (Its key is a number,
    // or a union of them: `fns[i](todo)` of a tuple, `i: 0 | 1`.)
    if (parent.kind === k.ElementAccessExpression && this.facts.isList(this.withoutNullish(this.typeAt(node))) &&
        this.unionMembers([this.typeAt((parent as Ast.ElementAccessExpression).argumentExpression)])
          .every((member) => member.flags & this.host.backend.sync.TypeFlags.NumberLike)) return undefined;
    // `list.push.call(...)`, `list[key](x)`: what the method does with the list is out of sight.
    if (name === undefined && this.facts.isList(this.withoutNullish(this.typeAt(node)))) return call;
    if (name !== undefined && this.facts.isList(this.withoutNullish(this.typeAt(node)))) {
      if (!ARRAY_READS.has(name)) return call;
      const use = this.unreadCallbacks(u, call, name === 'reduce' || name === 'reduceRight' ? [0, 1] : [0]);
      if (use) return use;
      if (ITEM_RESULTS.has(name) || ((name === 'reduce' || name === 'reduceRight') && !this.unreadPlain(call))) return this.unreadNext(u, call);
      if ((name === 'map' || name === 'flatMap') && call.arguments.some((arg) => this.returnsItem(arg))) return this.unreadNext(u, call);
      return undefined;
    }
    // Calling a function an item holds (`column.cell(todo)`): what it returns is its own.
    return undefined;
  }

  /** For `unreadUse`: the value spread into a list or into a call's arguments. */
  private unreadSpread(u: UnreadWalk, node: Ast.Node, parent: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (parent.parent?.kind === k.ArrayLiteralExpression) return this.unreadNext(u, parent.parent);
    // `sortBy(...args)`: a library function reads its arguments, as when written one by one (see the call's case).
    const call = parent.parent;
    if (call?.kind === k.CallExpression && !same((call as Ast.CallExpression).expression, parent) && this.isExternalCall(call as Ast.CallExpression)) {
      const use = this.unreadCallbacks(u, call as Ast.CallExpression, [0, 1, 2], node);
      if (use) return use;
      return this.unreadPlain(call) ? undefined : this.unreadNext(u, call);
    }
    // `show(...args)` of a function of the project: the call hands on the items, not the list, and they land in the
    // parameters from the spread's place on (from the first, after another spread), each a use as when passed one by one.
    if ((call?.kind === k.CallExpression || call?.kind === k.NewExpression) && !same((call as Ast.CallExpression).expression, parent)) {
      const args: readonly Ast.Node[] = (call as Ast.CallExpression).arguments ?? [];
      const at = args.indexOf(parent);
      let fns = at < 0 ? [] : this.calleeBodies(call as Ast.CallExpression);
      // (`cb(...args)` with `cb` a parameter: the functions callers pass for it, as for an argument written out.)
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      const declared = at >= 0 && !fns.length && callee.kind === k.Identifier ? this.declarationOf(callee) : undefined;
      if (declared?.kind === k.Parameter && declared.parent && this.isFnNode(declared.parent)) {
        const owner = declared.parent as FnNode;
        const binders = this.host.bindersOf(owner, owner.parameters.indexOf(declared as Ast.ParameterDeclaration), []);
        if (!binders.unknown && !binders.overflow) fns = [...binders.fns];
      }
      if (fns.length) {
        const from = args.slice(0, at).some((arg) => arg.kind === k.SpreadElement) ? 0 : at;
        for (const fn of fns) {
          for (let index = from; index < Math.max(fn.parameters.length, from + 1); index++) {
            const use = this.unreadParameter(u, fn, index + (this.hasOwnThis(fn) ? 1 : 0), call);
            if (use) return use;
          }
        }
        return undefined;
      }
    }
    return parent;
  }

  /** For `unreadUse`: the value handed to a call or `new`. */
  private unreadArgument(u: UnreadWalk, node: Ast.Node, parent: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    const call = parent as Ast.CallExpression;
    const member = this.calleeMember(call.expression);
    const owner = member?.receiver && this.skipOuter(member.receiver);
    const builtin = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
    const index = (call.arguments ?? []).indexOf(node as Ast.Expression);
    if (index < 0) return call;
    if (index === 0 && member?.name && ((builtin === 'Object' && OBJECT_MUTATORS.has(member.name)) || (builtin === 'Reflect' && REFLECT_MUTATORS.has(member.name)))) return call;
    // `Array.prototype.push.call(list, x)`, `fn.apply(null, [list])`.
    if (member?.name === 'call' || member?.name === 'apply' || member?.name === 'bind') return call;
    if (parent.kind === k.CallExpression && this.isExternalCall(call)) {
      // A library function: what it hands back (`Object.values(cells)`, `Array.from(list)`), and what functions given with it get.
      const use = this.unreadCallbacks(u, call, [0, 1, 2], node);
      if (use) return use;
      return this.unreadPlain(call) ? undefined : this.unreadNext(u, call);
    }
    let fns = this.calleeBodies(call);
    // `visit(column)` with `visit` a parameter: the functions callers pass for it.
    const callee = this.skipOuter(call.expression);
    const declared = !fns.length && callee.kind === k.Identifier ? this.declarationOf(callee) : undefined;
    if (declared?.kind === k.Parameter && declared.parent && this.isFnNode(declared.parent)) {
      const owner = declared.parent as FnNode;
      const binders = this.host.bindersOf(owner, owner.parameters.indexOf(declared as Ast.ParameterDeclaration), []);
      if (!binders.unknown && !binders.overflow) fns = [...binders.fns];
      if (!fns.length) return call;
    }
    if (!fns.length) return call;
    for (const fn of fns) {
      const use = this.unreadParameter(u, fn, index, call);
      if (use) return use;
    }
    return undefined;
  }

  /** For `unreadUse`: the value given to an element as a prop (`<Grid columns={columns} />`). */
  private unreadProp(u: UnreadWalk, node: Ast.Node, parent: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    const attribute = parent.parent;
    if (attribute?.kind !== k.JsxAttribute) return parent;
    const element = attribute.parent?.parent;
    const prop = (attribute as Ast.JsxAttribute).name;
    if (!element || prop.kind !== k.Identifier) return attribute;
    const tag = (element as Ast.JsxSelfClosingElement).tagName;
    if (tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return undefined;
    // A component of a package, a class (`<AgGridReact columnDefs={columns}>`) or a function declared without code: it
    // reads its props, as a library function reads its arguments; functions given beside it may be given the items,
    // and are followed.
    const { fn, packaged } = this.tagComponent(element as Ast.JsxSelfClosingElement);
    const props = fn?.parameters[0];
    if (!fn || packaged) {
      if (!packaged) return attribute;
      for (const other of (attribute.parent as Ast.JsxAttributes).properties) {
        const given = other.kind === k.JsxAttribute ? (other as Ast.JsxAttribute).initializer : undefined;
        const value = given?.kind === k.JsxExpression ? (given as Ast.JsxExpression).expression : undefined;
        if (!value || same(other, attribute) || !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).length) continue;
        const fns = this.functionsOf(value);
        if (!fns.length) return value;
        for (const each of fns) {
          for (const index of [0, 1, 2]) {
            const use = this.unreadParameter(u, each, index, value);
            if (use) return use;
          }
        }
      }
      return undefined;
    }
    if (!props) return undefined;
    return this.propUse(props, (prop as Ast.Identifier).text, (name: Ast.Node) => this.unreadThrough(u, name), (node: Ast.Node) => this.unreadNext(u, node)) ;
  }

  /** For `unreadUse`: the value returned, by a callback or a function of the project. */
  private unreadReturned(u: UnreadWalk, parent: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    // What a callback returns: into what the array method or library function it is given hands back.
    let fn: Ast.Node | undefined = parent.kind === k.ArrowFunction ? parent : parent.parent;
    while (fn && !this.isFunctionBoundary(fn)) fn = fn.parent;
    if (fn && this.isFnNode(fn) && !this.callbackOf(fn)) {
      // `return columns` of a function of the project: into the result at each call of it (see `Compiler.returnedUse`).
      return this.host.returnedUse(fn) ?? undefined;
    }
    if (!fn || !this.isFunctionLiteral(fn)) return parent;
    let outer: Ast.Node = fn;
    while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
    const call = outer.parent;
    if (call?.kind !== k.CallExpression || same((call as Ast.CallExpression).expression, outer)) return parent;
    const member = this.calleeMember((call as Ast.CallExpression).expression);
    if (member?.name && ARRAY_READS.has(member.name) && this.facts.isList(this.withoutNullish(this.typeAt(member.receiver)))) {
      return ['map', 'flatMap', 'reduce', 'reduceRight'].includes(member.name) ? this.unreadNext(u, call) : undefined;
    }
    if (this.isExternalCall(call as Ast.CallExpression)) return this.unreadPlain(call) ? undefined : this.unreadNext(u, call);
    return parent;
  }

  /** Where the result of a call of a function of the project is used other than as a read (see `unreadUse`), for `Compiler.returnedUse`. */
  resultUse(call: Ast.CallExpression): Ast.Node | undefined {
    return this.unreadUse(call, 0, new Set());
  }

  /** Where a component's prop `name` is used other than as a read (see `unreadUse`): through `props.name`, or what a pattern binds for it. */
  private propUse(props: Ast.ParameterDeclaration, name: string, through: (name: Ast.Node) => Ast.Node | undefined,
    next: (node: Ast.Node) => Ast.Node | undefined): Ast.Node | undefined {
    const k = this.kind;
    if (props.name.kind === k.ObjectBindingPattern) {
      for (const element of (props.name as Ast.ObjectBindingPattern).elements) {
        if (element.dotDotDotToken) return element;
        const key = element.propertyName ?? element.name ? this.nameOfProperty((element.propertyName ?? element.name)!) : undefined;
        if (key === undefined) return element;
        if (key === name) return element.name ? through(element.name) : element;
      }
      return undefined;
    }
    if (props.name.kind !== k.Identifier) return props;
    const symbol = this.symbolAt(props.name);
    if (!symbol) return props;
    for (const handle of this.referencesTo(symbol, props.getSourceFile().fileName)) {
      const reference = handle.resolve();
      if (!reference || same(reference, props.name)) continue;
      let node = reference;
      while (node.parent && this.isWrapper(node.parent)) node = node.parent;
      const access = node.parent;
      if (access && (access.kind === k.PropertyAccessExpression || access.kind === k.ElementAccessExpression) && same((access as Ast.PropertyAccessExpression).expression, node)) {
        const key = this.calleeMember(access)?.name;
        if (key === undefined) return access;
        if (key !== name) continue;
        const use = next(access);
        if (use) return use;
        continue;
      }
      // `{...props}`, `props` handed on: what it is given there is out of sight.
      return reference;
    }
    return undefined;
  }

  /** An assignment, update or `delete` that writes `node`: its left side, also inside a destructuring target (`[list[0]] = [x]`). */
  private writtenAt(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let target = node;
    for (let depth = 0; depth < 8; depth++) {
      while (target.parent && this.isWrapper(target.parent)) target = target.parent;
      const parent = target.parent;
      if (!parent) return undefined;
      if (this.isAssignment(parent)) return same(parent.left, target) ? parent : undefined;
      if (parent.kind === k.DeleteExpression) return parent;
      if (parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression) {
        const operator = (parent as Ast.PrefixUnaryExpression).operator;
        return operator === k.PlusPlusToken || operator === k.MinusMinusToken ? parent : undefined;
      }
      if ((parent.kind === k.ForOfStatement || parent.kind === k.ForInStatement) && same((parent as Ast.ForOfStatement).initializer, target)) return parent;
      // Inside a pattern written as a literal: `[a, list[0]] = ...`, `({ cell: item.cell } = ...)`.
      if (parent.kind === k.ArrayLiteralExpression || parent.kind === k.SpreadElement || parent.kind === k.ShorthandPropertyAssignment || parent.kind === k.SpreadAssignment ||
          (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, target)) || parent.kind === k.ObjectLiteralExpression) {
        target = parent;
        continue;
      }
      return undefined;
    }
    return undefined;
  }
}
