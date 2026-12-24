/**
 * The places in a function that read or write a field by name, and what is replaced after.
 */
import type { FieldSite, FnNode } from '../analysis-types.ts';
import { INDEX_NAME, LATER_BUILTINS, LATER_HOOKS, LIST_NAMES, NO_NAMES } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { ARRAY_CALLBACKS, isExternalPath } from '../builtins.ts';
import type { PropertyNames } from '../../checker/facts.ts';
import { ANY_NAMES, unionNames, type FieldWrites } from '../field-writes.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { CalledWrites } from './called-writes.ts';

export abstract class FieldSites extends CalledWrites {
  /** Writes by property name in a function or module (see `fieldSitesIn`). */
  private fieldSites = new Map<string, { sites: readonly FieldSite[]; pending: ReadonlySet<string> }>();
  /** Whether the callee of a call declares a function for its parameter `index` (any parameter, for undefined): a callback it may call (in `HiddenHolders`). */
  protected abstract takesFunctionAt(call: Ast.CallExpression | Ast.NewExpression, index: number | undefined): boolean;
  /** The property names a computed key can evaluate to, from its type (in `PassedArguments`). */
  protected abstract computedNames(expression: Ast.Node): string[] | undefined;

  /** The `const` name a value is the whole initializer of (`const f = value`), if any. */
  protected variableHolding(value: Ast.Node): Ast.Identifier | undefined {
    const k = this.kind;
    let holder = value;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    const variable = holder.parent;
    if (variable?.kind !== k.VariableDeclaration || !same((variable as Ast.VariableDeclaration).initializer, holder)) return undefined;
    const name = (variable as Ast.VariableDeclaration).name;
    return name.kind === k.Identifier && this.isConstName(name) ? name as Ast.Identifier : undefined;
  }

  /**
   * The property names a reference depends on: each name on its way (`p.opts.size`
   * reads `opts` and `size`), and every name inside the value when it is an object.
   */
  protected namesRead(reference: Ast.Node): PropertyNames {
    const k = this.kind;
    const names = new Set<string>();
    let index = false;
    let any = false;
    let node = this.skipOuter(reference);
    let value = node;
    // `count.peek`: what it returns is the signal's `value`.
    if (node.kind === k.PropertyAccessExpression && node.parent?.kind === k.CallExpression && this.signalRead(node.parent)) {
      names.add('value');
      value = node.parent;
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    while (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      if (node.kind === k.PropertyAccessExpression) names.add((node as Ast.PropertyAccessExpression).name.text);
      else {
        const access = node as Ast.ElementAccessExpression;
        const key = this.literalKey(access.argumentExpression);
        const keys = key !== undefined ? [key] : this.computedNames(access.argumentExpression);
        if (keys) for (const name of keys) names.add(name);
        else if (this.mayBeList(access.expression)) index = true;
        else any = true;
      }
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    const type = this.typeAt(value);
    if (this.mayBeObject(type)) {
      const inside = this.facts.deepNames(type);
      for (const name of inside.names) names.add(name);
      index ||= !!inside.index;
      any ||= !!inside.any;
    }
    return { names, ...(index ? { index } : {}), ...(any ? { any } : {}) };
  }

  /**
   * The declarations a reference starts from, and those of the `const`s it is another
   * name for (`const { o } = p` starts from `p` too): the read reaches their objects, so
   * none of them is ever another object.
   */
  protected readRoots(reference: Ast.Node): ReadonlySet<string> {
    const k = this.kind;
    const out = new Set<string>();
    const visit = (node: Ast.Node, depth: number) => {
      const root = this.rootOf(node);
      if (root.kind !== k.Identifier || depth > 8) return;
      const declaration = this.declarationOf(root);
      if (!declaration || out.has(keyOf(declaration))) return;
      out.add(keyOf(declaration));
      this.rootDeclarations.set(keyOf(declaration), declaration);
      let variable: Ast.Node | undefined = declaration;
      while (variable && (variable.kind === k.BindingElement || variable.kind === k.ObjectBindingPattern || variable.kind === k.ArrayBindingPattern)) {
        variable = variable.parent;
      }
      const initializer = variable?.kind === k.VariableDeclaration ? (variable as Ast.VariableDeclaration).initializer : undefined;
      if (initializer) visit(initializer, depth + 1);
    };
    visit(reference, 0);
    return out;
  }

  /** A name both sides have (`*`: one the compiler cannot name), or undefined when a write cannot change the read. */
  protected overlap(write: PropertyNames, read: PropertyNames): string | undefined {
    const reads = read.names.size > 0 || !!read.index || !!read.any;
    if (write.any && reads) return '*';
    for (const name of write.names) {
      if (read.any || read.names.has(name) || (read.index && INDEX_NAME.test(name))) return name;
      // A list's length and its elements change each other: `length = 1` drops `[1]`, `[2] = x` makes `length` 3.
      if (name === 'length' && (read.index || [...read.names].some((other) => INDEX_NAME.test(other)))) return name;
      if (INDEX_NAME.test(name) && read.names.has('length')) return name;
    }
    if (write.index) {
      if (read.any || read.index) return '*';
      for (const name of read.names) if (INDEX_NAME.test(name)) return name;
    }
    return undefined;
  }

  protected named(...names: (string | undefined)[]): PropertyNames {
    return { names: new Set(names.filter((name) => name !== undefined)) };
  }

  /** The names an element write (`x[key] = ...`) may write. */
  private keyNames(key: Ast.Node, receiver: Ast.Node): PropertyNames {
    const { TypeFlags } = this.host.backend.sync;
    const list = this.mayBeList(receiver);
    const literal = this.literalKey(key);
    if (literal !== undefined) return this.named(literal, list && INDEX_NAME.test(literal) ? 'length' : undefined);
    const names = this.computedNames(key);
    if (names) return this.named(...names, list ? 'length' : undefined);
    return list && this.typeAt(this.skipOuter(key)).flags & TypeFlags.NumberLike ? LIST_NAMES : ANY_NAMES;
  }

  /** The names a value has of its own, which `Object.assign` copies onto its target. */
  private ownNames(source: Ast.Node): PropertyNames {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const node = this.skipOuter(source);
    if (node.kind === k.ObjectLiteralExpression) {
      let out = NO_NAMES;
      for (const property of (node as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) out = unionNames(out, this.ownNames((property as Ast.SpreadAssignment).expression));
        else {
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          const computed = name === undefined && (property as Ast.PropertyAssignment).name?.kind === k.ComputedPropertyName
            ? this.computedNames(((property as Ast.PropertyAssignment).name as Ast.ComputedPropertyName).expression)
            : undefined;
          out = unionNames(out, name !== undefined ? this.named(name) : computed ? this.named(...computed) : ANY_NAMES);
        }
      }
      return out;
    }
    const type = this.checker.getNonNullableType(this.typeAt(node));
    if (this.facts.isList(type)) return LIST_NAMES;
    if (!(type.flags & TypeFlags.Object) || this.checker.getIndexInfosOfType(type).length) return type.flags & TypeFlags.Primitive ? NO_NAMES : ANY_NAMES;
    return this.named(...this.checker.getPropertiesOfType(type).map((property) => property.name));
  }

  /** The names a built-in that changes its first argument writes (`Object.assign`, `Reflect.set`, ...). */
  protected mutatorNames(name: string, args: readonly Ast.Node[]): PropertyNames {
    const k = this.kind;
    if (args.some((arg) => arg.kind === k.SpreadElement)) return ANY_NAMES;
    if (name === 'assign') return args.slice(1).reduce((names, source) => unionNames(names, this.ownNames(source)), NO_NAMES);
    if (name === 'defineProperties') return args[1] ? this.ownNames(args[1]) : ANY_NAMES;
    if ((name === 'defineProperty' || name === 'set' || name === 'deleteProperty') && args[1]) {
      const literal = this.literalKey(args[1]);
      const names = literal !== undefined ? [literal] : this.computedNames(args[1]);
      return names ? this.named(...names) : ANY_NAMES;
    }
    // `setPrototypeOf` changes what every inherited name reads.
    return ANY_NAMES;
  }

  /**
   * The writes code in `container` makes, by property name (functions made in it
   * included, `skip` left out): assignments, updates, `delete`, destructuring
   * assignments, built-ins that change their argument, array mutators, and what calls
   * of project functions, getters and setters write (see `fieldWrites`). `pending` names
   * the summaries used before they were complete: the answer is not kept then.
   */
  protected fieldSitesIn(container: Ast.Node, skip?: Ast.Node): { sites: readonly FieldSite[]; pending: ReadonlySet<string> } {
    const key = skip ? `${keyOf(container)}-${keyOf(skip)}` : keyOf(container);
    const known = this.fieldSites.get(key);
    if (known) return known;
    const k = this.kind;
    const sites: FieldSite[] = [];
    const pending = new Set<string>();
    const calls: { call: Ast.CallExpression | Ast.NewExpression; site: Ast.Node | undefined; later: boolean }[] = [];
    const tagged: { call: Ast.TaggedTemplateExpression; site: Ast.Node | undefined; later: boolean }[] = [];
    const accessors: { access: Ast.PropertyAccessExpression; value: Ast.Node | undefined; site: Ast.Node | undefined; later: boolean }[] = [];
    const stored: { value: Ast.Node; at: Ast.Node }[] = [];
    const add = (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra: Partial<FieldSite> = {}) => {
      sites.push({ names, ...(receiver ? { receiver } : {}), at, site: site ?? at, ...(later ? { later } : {}), ...extra });
    };
    const target = (node: Ast.Node, at: Ast.Node, site: Ast.Node | undefined, later: boolean): void => {
      node = this.skipOuter(node);
      if (node.kind === k.PropertyAccessExpression) {
        const access = node as Ast.PropertyAccessExpression;
        add(this.named(access.name.text), access.expression, at, site, later);
      } else if (node.kind === k.ElementAccessExpression) {
        const access = node as Ast.ElementAccessExpression;
        add(this.keyNames(access.argumentExpression, access.expression), access.expression, at, site, later);
      } else if (node.kind === k.Identifier) {
        sites.push({ names: NO_NAMES, binding: node, at, site: site ?? at, ...(later ? { later } : {}) });
      } else if (node.kind === k.ObjectLiteralExpression) {
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.PropertyAssignment) target((property as Ast.PropertyAssignment).initializer, at, site, later);
          else if (property.kind === k.ShorthandPropertyAssignment) target((property as Ast.ShorthandPropertyAssignment).name, at, site, later);
          else if (property.kind === k.SpreadAssignment) target((property as Ast.SpreadAssignment).expression, at, site, later);
        }
      } else if (node.kind === k.ArrayLiteralExpression) {
        for (const element of (node as Ast.ArrayLiteralExpression).elements) {
          if (element.kind === k.SpreadElement) target((element as Ast.SpreadElement).expression, at, site, later);
          else if (element.kind !== k.OmittedExpression) target(element, at, site, later);
        }
      } else if (this.isAssignment(node) && node.operatorToken.kind === k.EqualsToken) {
        target(node.left, at, site, later); // `[x.n = 1] = list`: the default
      }
    };
    const visit = (node: Ast.Node, site: Ast.Node | undefined, later: boolean): void => {
      if (skip && same(node, skip)) return;
      if (!same(node, container)) {
        if (this.isFunctionBoundary(node)) {
          // A callback a call runs right away runs where the call is; any other function, whenever it is called.
          const now = this.runsNow(node);
          if (now === 'never') return;
          node.forEachChild((child) => visit(child, now ? site ?? now : undefined, later));
          return;
        }
        if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) {
          node.forEachChild((child) => visit(child, undefined, true));
          return;
        }
      }
      if (this.isAssignment(node)) {
        target(node.left, node, site, later);
        const left = this.skipOuter(node.left);
        if (left.kind === k.PropertyAccessExpression) accessors.push({ access: left as Ast.PropertyAccessExpression, value: node.right, site, later });
        // A function stored by name may be called by anything that reaches it.
        const right = this.skipOuter(node.right);
        if (left.kind !== k.Identifier && (right.kind === k.Identifier || right.kind === k.PropertyAccessExpression)) stored.push({ value: right, at: node });
      } else if (node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression) {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.PlusPlusToken || unary.operator === k.MinusMinusToken) target(unary.operand, node, site, later);
      } else if (node.kind === k.DeleteExpression) {
        target((node as Ast.DeleteExpression).expression, node, site, later);
      } else if (node.kind === k.ForOfStatement || node.kind === k.ForInStatement) {
        const initializer = (node as Ast.ForOfStatement).initializer;
        if (initializer.kind !== k.VariableDeclarationList) target(initializer, node, site, later);
      } else if (node.kind === k.CallExpression || node.kind === k.NewExpression) {
        calls.push({ call: node as Ast.CallExpression, site, later });
      } else if (node.kind === k.TaggedTemplateExpression) {
        tagged.push({ call: node as Ast.TaggedTemplateExpression, site, later });
      } else if (node.kind === k.PropertyAccessExpression) {
        // A getter runs when it is read.
        const parent = node.parent;
        const written = parent && this.isAssignment(parent) && same(parent.left, node) && parent.operatorToken.kind === k.EqualsToken;
        if (!written) accessors.push({ access: node as Ast.PropertyAccessExpression, value: undefined, site, later });
      }
      node.forEachChild((child) => visit(child, site, later));
    };
    visit(container, undefined, false);
    this.prefetchSymbols([
      ...calls.flatMap(({ call }) => (this.calleeName(call) ? [this.calleeName(call)!] : [])),
      ...accessors.map(({ access }) => access.name),
    ]);
    const { SymbolFlags } = this.host.backend.sync;
    for (const { access, value, site, later } of accessors) {
      const symbol = this.symbolAt(access.name);
      if (!symbol || !(symbol.flags & SymbolFlags.Accessor)) continue;
      const kind = value ? k.SetAccessor : k.GetAccessor;
      for (const handle of symbol.declarations) {
        if (handle.kind !== kind || isExternalPath(handle.path)) continue;
        const accessor = handle.resolve() as FnNode | undefined;
        if (!accessor?.body) continue;
        this.summaryWrites(accessor, access, access.expression, value ? [value] : [], site, later, false, pending, add);
      }
    }
    for (const { call, site, later } of calls) this.callWrites(call, site, later, pending, add, container);
    for (const { call, site, later } of tagged) this.tagWrites(call, site, later, pending, add, container);
    for (const { value, at } of stored) for (const fn of this.functionsOf(value)) this.handedWrites(fn, at, undefined, true, pending, add);
    sites.sort((a, b) => a.at.pos - b.at.pos);
    const out = { sites, pending };
    if (!pending.size) this.fieldSites.set(key, out);
    return out;
  }

  /**
   * Whether a function is a callback a call runs right away, and which call: one an
   * array method is given, one called where it is written, or one a project function
   * calls before it returns (see `FieldWrites.callsNow`). `never` for a method of an
   * object literal that a later property of the same name replaces.
   */
  protected runsNow(fn: Ast.Node): Ast.Node | 'never' | undefined {
    const k = this.kind;
    if (!this.isFunctionLiteral(fn) && fn.kind !== k.MethodDeclaration) return undefined;
    const path: string[] = [];
    let node: Ast.Node = fn;
    for (let depth = 0; depth < 8; depth++) {
      let parent = node.parent;
      while (parent && this.isWrapper(parent)) {
        node = parent;
        parent = node.parent;
      }
      if (!parent) return undefined;
      const method = same(node, fn) && fn.kind === k.MethodDeclaration && parent.kind === k.ObjectLiteralExpression;
      if (method || (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, node))) {
        const property = method ? node : parent;
        const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
        if (name === undefined) return undefined;
        const literal = property.parent as Ast.ObjectLiteralExpression;
        if (this.replacedAfter(literal, property, name)) return 'never';
        path.unshift(name);
        node = literal;
        continue;
      }
      if (parent.kind === k.SpreadAssignment) {
        const outer = parent.parent as Ast.ObjectLiteralExpression;
        if (path.length && this.replacedAfter(outer, parent, path[0]!)) return 'never';
        node = outer;
        continue;
      }
      if (parent.kind !== k.CallExpression && parent.kind !== k.NewExpression) return undefined;
      const call = parent as Ast.CallExpression;
      if (same(call.expression, node)) return path.length ? undefined : call;
      const args = call.arguments ?? [];
      const index = args.findIndex((arg) => same(arg, node));
      if (index < 0 || args.slice(0, index).some((arg) => arg.kind === k.SpreadElement)) return undefined;
      if (!path.length) {
        const member = this.calleeMember(call.expression);
        if (member && ARRAY_CALLBACKS.has(member.name ?? '') && this.isListValue(member.receiver)) return call;
      }
      const callees = this.calleeBodies(call);
      // Any of the functions the call may run that calls it before returning runs it now (an override that does, say).
      const now = callees.some((callee) =>
        this.host.fieldWritesFor(callee).callsNow.some((entry) => entry.index === index && entry.path.join('\0') === path.join('\0')));
      return now ? call : undefined;
    }
    return undefined;
  }

  /**
   * The call of code out of sight (a built-in, a hook, a library) a function written in
   * place is handed to, where the callee declares a function there and may call it before
   * it returns (`JSON.parse(text, (key, value) => ...)`, `new Promise((resolve) => ...)`,
   * `useMemo(() => ...)`, `ext.run(() => ...)`): its code runs there. Not one that keeps
   * it for later (`setTimeout`, `useEffect`, see `LATER_BUILTINS`).
   */
  protected runByHidden(fn: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const call = node.parent;
    if (call?.kind !== k.CallExpression && call?.kind !== k.NewExpression) return undefined;
    const args = (call as Ast.CallExpression).arguments ?? [];
    const index = args.findIndex((arg) => same(arg, node));
    if (index < 0 || args.slice(0, index).some((arg) => arg.kind === k.SpreadElement)) return undefined;
    const target = this.calleeTarget((call as Ast.CallExpression).expression);
    const handles = target?.symbol?.declarations ?? [];
    if (!this.outOfSight(handles) || handles.some((handle) => handle.path === this.host.generatedPath)) return undefined;
    if (LATER_BUILTINS.has(target!.text) || LATER_HOOKS.has(target!.text)) return undefined;
    return this.takesFunctionAt(call as Ast.CallExpression, index) ? call : undefined;
  }

  /** Whether a property of an object literal is replaced by a later one of the same name. */
  private replacedAfter(literal: Ast.ObjectLiteralExpression, property: Ast.Node, name: string): boolean {
    const k = this.kind;
    let after = false;
    for (const other of literal.properties) {
      if (same(other, property)) after = true;
      else if (after && other.kind !== k.SpreadAssignment && this.nameOfProperty((other as Ast.PropertyAssignment).name) === name) return true;
    }
    return false;
  }
}
