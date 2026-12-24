/**
 * What code of the project writes into members: the functions a method or a function-typed member may be
 * (`memberImplementations`), and each place a name is written (`membersNamed`), prototypes and built-ins that write
 * included.
 */
import type { ClonedProps, Member, Passed } from '../analysis-results.ts';
import type { FnNode, PropertyValues } from '../analysis-types.ts';
import { ANY_MEMBER, BUILTIN_WRITES, CLONE, PROTOTYPE } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { framed, type Lazy } from '../../checker/text-reads.ts';
import { FeedCallbacks } from './feed-callbacks.ts';

export abstract class MemberWrites extends FeedCallbacks {
  /** The names this module calls `cloneElement` by (`import { cloneElement as clone }`). */
  private readonly clones = new Set([CLONE]);
  private cloned: ClonedProps | undefined;
  /** What `memberImplementations` found for a callee. */
  private implementations = new Map<string, Passed | undefined>();
  protected abstract assignedWrite(variable: Ast.VariableDeclaration, own?: boolean): Ast.Node | undefined;

  /**
   * The functions a call of a member of a class, interface or object type of the project
   * may run (`base.render(todo)`, `this.draw(todo)`): the one the checker resolves, and
   * the member of that name of every class, object literal or assignment of the project
   * whose holder is of the receiver's type (an override in a subclass, a class or object
   * implementing an interface). Something it cannot tell (a getter, a parameter property,
   * a function out of sight), or an interface's or abstract member nothing implements, is
   * `unknown`. Undefined for any other callee.
   */
  protected memberImplementations(callee: Ast.Node): Passed | undefined {
    const k = this.kind;
    const member = this.calleeMember(callee);
    if (member?.name === undefined || member.receiver.kind === k.SuperKeyword) return undefined;
    const declarations: (Ast.Node | undefined)[] = (this.symbolAt(member.nameNode)?.declarations ?? []).map((handle) => !isExternalPath(handle.path) ? handle.resolve() : undefined);
    const typed = declarations.filter((declaration): declaration is Ast.Node => {
      const parent = declaration?.parent;
      return !!parent && (parent.kind === k.ClassDeclaration || parent.kind === k.ClassExpression || parent.kind === k.InterfaceDeclaration || parent.kind === k.TypeLiteral);
    });
    if (!typed.length) return undefined;
    const receiver = this.constraintOf(this.withoutNullish(this.typeAt(member.receiver)));
    // A cast can give a loose object the type of a class without giving it
    // the class's methods. What the checker names then need not be what runs.
    if (this.isLoose(receiver)) {
      const methods = typed.filter((declaration): declaration is FnNode => this.isFnNode(declaration) && !!declaration.body);
      return methods.length ? { fns: methods, params: [], unknown: member.receiver } : undefined;
    }
    const key = `${keyOf(callee)}`;
    // A call that gets every implementation of the project depends on modules it does not reach through imports, which may add
    // or drop one (see `Compiler.dependencyOf`).
    const dispatched = (passed: Passed | undefined) => {
      if (passed) this.typeDispatched = true;
      return passed;
    };
    if (this.implementations.has(key)) return dispatched(this.implementations.get(key));
    // Once per member and receiver type in the project: every call of `render` on a `Cell` shares the answer.
    const inTest = this.host.testOnlyForDispatch(this.file);
    // A copy may escape and stand in for an instance. A write to the copy
    // cannot change the named class itself, even when the copy is typed any.
    const dynamic = this.host.membersNamed(ANY_MEMBER);
    const distinct = dynamic.some((write) => write.created?.()) && this.classReceiver(member.receiver);
    const byType = `${member.name}:${receiver.id}:${typed.map((declaration) => keyOf(declaration)).join(',')}:${inTest}:${distinct}`;
    const name = member.name;
    const known = this.host.implementationsByType.get(byType, name, () => {
      const out: Passed = { fns: [], params: [] };
      const add = (fn: FnNode) => {
        if (!out.fns.some((other) => same(other, fn))) out.fns.push(fn);
      };
      for (const declaration of typed) {
        const fn = this.isFnNode(declaration) ? this.implementationOf(declaration) : undefined;
        if (fn?.body) add(fn);
        else if (declaration.kind === k.PropertyDeclaration || declaration.kind === k.GetAccessor) {
          // `render = (todo: Todo) => ...`: what the field holds.
          const found = this.host.memberFunctions({ member: declaration, holder: declaration.parent!, value: (declaration as Ast.PropertyDeclaration).initializer });
          for (const other of found.fns) add(other);
          out.params.push(...found.params);
          out.unknown ??= found.unknown;
        }
      }
      // The holders' types and whether each is the receiver's, in two round trips for all of them.
      // A class or object only test files make never reaches code other modules run (outside tests: a test's own call sees them).
      // (Also what a built-in writes under a name the compiler cannot tell: `Object.defineProperty(r, key, ...)`; not
      // a write onto an object that never leaves its binding, which only a call on that binding sees: see `writtenMembers`.)
      const candidates = [...this.host.membersNamed(name), ...dynamic].filter((candidate) => !(distinct && candidate.created?.()) &&
        !typed.some((declaration) => same(declaration, candidate.member)) &&
        (inTest || !this.host.testOnlyForDispatch(candidate.holder.getSourceFile().fileName)) && !candidate.local?.());
      this.prefetchTypes(candidates.filter((candidate) => !candidate.isStatic && candidate.holder.kind !== k.ClassExpression).map((candidate) => candidate.holder));
      const holders = candidates.map((candidate) => this.holderType(candidate));
      const checked = holders.map((holder, index) => ({ holder, index })).filter((entry): entry is { holder: Sync.Type; index: number } => !!entry.holder);
      const assignable = this.host.batch(checked.map(({ holder }) => this.checker.isTypeAssignableTo.gen(holder, receiver)));
      const admitted = new Set(checked.filter((_, at) => assignable[at]).map(({ index }) => index));
      for (const [index, candidate] of candidates.entries()) {
        if (!admitted.has(index)) continue;
        const found = this.host.memberFunctions(candidate);
        for (const fn of found.fns) add(fn);
        out.params.push(...found.params);
        out.unknown ??= found.unknown;
      }
      // A prototype set on a value of the receiver's type, in any module (`Object.setPrototypeOf(shared, Done.prototype)` of an
      // instance another module exports, `r.__proto__ = proto` in a function given one): what it holds under the name runs too.
      // (A value whose type says nothing, `any`, is any value: not taken for one of this type.)
      const prototypes = this.host.membersNamed(PROTOTYPE).filter((candidate) =>
        (candidate.member.kind !== k.CallExpression || candidate.builtin?.() !== false) &&
        (inTest || !this.host.testOnlyForDispatch(candidate.holder.getSourceFile().fileName)) && !candidate.local?.());
      if (prototypes.length) {
        const set = prototypes.map((candidate) => this.withoutNullish(this.typeAt(this.skipOuter(candidate.holder))));
        const onType = this.host.batch(set.map((holder) => this.checker.isTypeAssignableTo.gen(holder, receiver)));
        for (const [index, candidate] of prototypes.entries()) {
          if (!onType[index] || this.isLoose(set[index]!)) continue;
          const held = this.prototypeHolds(candidate, name, 0);
          for (const value of held.values) {
            const found = this.callbacksIn(value);
            for (const fn of found.fns) add(fn);
            out.params.push(...found.params);
            out.unknown ??= found.unknown;
          }
          out.unknown ??= held.unknown;
        }
      }
      // Nothing of the project implements it: what runs is out of sight. (An interface of props
      // nothing implements in an object or class is followed where elements pass them.)
      if (!out.fns.length && !out.params.length) {
        if (!typed.some((declaration) => declaration.parent?.kind === k.ClassDeclaration || declaration.parent?.kind === k.ClassExpression)) return undefined;
        out.unknown ??= typed[0];
      }
      return out;
    });
    this.implementations.set(key, known);
    return dispatched(known);
  }

  /**
   * Whether the place following a receiver stopped at is an object whose type was given up there: a parameter typed `any` or
   * `object` (`function track(x: any) { log(x); return x; }`) or an object `Object.create` makes of
   * another's prototype. What a call outside the project gives as `any` (`JSON.parse(text) as View`) is taken for what it is said to be.
   */
  protected hiddenByAny(place: Ast.Node): boolean {
    const node = this.skipOuter(place);
    // (Not a type parameter: `function track<T>(x: T): T` keeps the type of what it is given.)
    const type = this.typeAt(node);
    if (!this.isLoose(type) || type.flags & this.host.backend.sync.TypeFlags.TypeParameter) return false;
    // (`Object.create(Base.prototype)` says which class it is.)
    const made = this.objectCall(node, 'create') ?? this.objectCreateOf(node, node.getSourceFile().fileName);
    if (made) return made.arguments.length !== 1 || this.calleeMember(made.arguments[0]!)?.name !== 'prototype';
    return node.kind === this.kind.Identifier && this.declarationOf(node)?.kind === this.kind.Parameter;
  }

  /** Object.create returns a new object, never the named class itself. */
  private classReceiver(receiver: Ast.Node): boolean {
    const k = this.kind;
    if (receiver.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(receiver);
    return declaration?.kind === k.ClassDeclaration && !isExternalPath(declaration.getSourceFile().fileName) &&
      !(declaration as Ast.ClassDeclaration).modifiers?.some((m) => m.kind === k.Decorator || m.kind === k.DeclareKeyword);
  }

  /**
   * Whether a call of a member is one of every implementation of the receiver's type
   * (`memberImplementations`) rather than of what callers pass for a parameter: a method or
   * field of a class, called on a parameter (`base.render(todo)`), which an exported
   * function may be given by a caller out of sight.
   */
  protected dispatchesByType(callee: Ast.Node): boolean {
    const k = this.kind;
    return this.classMethodCall(callee) && !!this.paramPathOf(callee) && !!this.memberImplementations(callee);
  }

  /** Whether a callee is a member declared by a class of the project (`base.render`, `this.draw`). */
  protected classMethodCall(callee: Ast.Node): boolean {
    const k = this.kind;
    const member = this.calleeMember(callee);
    if (member?.name === undefined || member.receiver.kind === k.SuperKeyword) return false;
    return (this.symbolAt(member.nameNode)?.declarations ?? []).some((handle) => {
      if (isExternalPath(handle.path)) return false;
      const parent = handle.resolve()?.parent;
      return !!parent && (parent.kind === k.ClassDeclaration || parent.kind === k.ClassExpression);
    });
  }

  /** The type of what holds a member of the index: a class's instances (its constructor, for a static member), an object literal, the object an assignment writes to. */
  protected holderType(candidate: Member): Sync.Type | undefined {
    const k = this.kind;
    const holder = candidate.holder;
    if (holder.kind === k.ClassDeclaration || holder.kind === k.ClassExpression) {
      const name = (holder as Ast.ClassDeclaration).name;
      // A static member: the class itself (`typeof Fmt`), the type of its name as a value.
      if (candidate.isStatic) {
        const symbol = name && this.symbolAt(name);
        return symbol ? this.checker.getTypeOfSymbol(symbol) : undefined;
      }
      // A class expression (`const Done = class extends Base {}`, a mixin's `return class extends base {}`)
      // types as its constructor: its instances are what that makes.
      if (holder.kind === k.ClassExpression) {
        const [made] = this.checker.getSignaturesOfType(this.typeAt(holder), this.host.backend.sync.SignatureKind.Construct);
        return made ? this.checker.getReturnTypeOfSignature(made) : undefined;
      }
      return this.typeAt(holder);
    }
    return this.withoutNullish(this.typeAt(holder));
  }

  /**
   * Every member this module writes under a name, for the project's index (`Host.membersNamed`):
   * methods, fields, accessors and parameter properties of classes; properties and methods of
   * object literals; assignments to a property (`registry.cell = fn`, `registry['cell'] = fn`).
   */
  membersNamed(name: string): readonly Member[] {
    if (!this.members) {
      const k = this.kind;
      const entries: [string | Ast.Node, Member][] = [];
      const computed: Ast.Node[] = [];
      const add = (key: string | Ast.Node | undefined, entry: Member) => {
        if (key === undefined) return;
        if (typeof key !== 'string' && key.kind === k.ComputedPropertyName) {
          const expression = this.skipOuter((key as Ast.ComputedPropertyName).expression);
          if (expression.kind === k.Identifier || expression.kind === k.PropertyAccessExpression) computed.push(expression);
        }
        entries.push([key, entry]);
      };
      const clone = this.sourceFile.text.includes(CLONE);
      const isStatic = (node: Ast.Node) => !!(node as { modifiers?: readonly Ast.Node[] }).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword);
      const visit = (node: Ast.Node): void => {
        const parent = node.parent;
        if ((node.kind === k.MethodDeclaration || node.kind === k.PropertyDeclaration || node.kind === k.GetAccessor || node.kind === k.SetAccessor ||
            node.kind === k.PropertyAssignment || node.kind === k.ShorthandPropertyAssignment) && parent &&
            (parent.kind === k.ClassDeclaration || parent.kind === k.ClassExpression || parent.kind === k.ObjectLiteralExpression)) {
          const named = (node as Ast.MethodDeclaration).name;
          const value = node.kind === k.PropertyDeclaration ? (node as Ast.PropertyDeclaration).initializer
            : node.kind === k.PropertyAssignment ? (node as Ast.PropertyAssignment).initializer
            : node.kind === k.ShorthandPropertyAssignment ? (node as Ast.ShorthandPropertyAssignment).name : undefined;
          add(named, { member: node, holder: parent, value, isStatic: isStatic(node) });
        } else if (node.kind === k.Parameter && parent?.kind === k.Constructor && (node as { modifiers?: readonly Ast.Node[] }).modifiers?.length &&
            (node as Ast.ParameterDeclaration).name.kind === k.Identifier) {
          // `constructor(private cell: Cell)`: a field set to whatever is passed.
          add(((node as Ast.ParameterDeclaration).name as Ast.Identifier).text, { member: node, holder: parent.parent });
        } else if (this.isAssignment(node)) {
          const left = this.skipOuter(node.left);
          const access = this.calleeMember(left);
          if (access) {
            const entry = { member: left, holder: access.receiver, value: node.right, local: this.stays(access.receiver) };
            if (access.name === undefined) this.computedWrites.push(entry);
            else add(access.name, entry);
          }
        } else if (clone && node.kind === k.Identifier && this.clones.has((node as Ast.Identifier).text)) {
          this.indexClone(node as Ast.Identifier, add);
        } else if (node.kind === k.CallExpression) {
          for (const write of this.builtinMemberWrites(node as Ast.CallExpression, false)) {
            const global = this.globalWrite(node as Ast.CallExpression);
            const stays = this.stays(write.entry.holder);
            const entry = { ...write.entry, builtin: global, local: framed(() => !global() || stays()) };
            if (write.name === ANY_MEMBER) {
              entry.created = this.createdObject(entry.holder);
              const clones = this.clonesInto(node as Ast.CallExpression);
              entry.local = framed(() => !global() || stays() || clones());
            }
            add(write.name, entry);
          }
        }
        node.forEachChild(visit);
      };
      this.sourceFile.forEachChild(visit);
      // A lookup can reach a module before prepare runs. Ask about its computed
      // keys together, then index them in source order alongside the plain names.
      if (computed.length > 1) this.prefetchTypes(computed);
      const all = new Map<string, Member[]>();
      for (const [key, entry] of entries) {
        const named = typeof key === 'string' ? key : this.nameOfProperty(key);
        if (named === undefined) continue;
        const list = all.get(named) ?? [];
        list.push(entry);
        all.set(named, list);
      }
      this.members = all;
    }
    return this.members.get(name) ?? [];
  }

  /** Indexes a use of `cloneElement` under its name: a call, with the props it sets, or a use as a value, which may set any. */
  private indexClone(name: Ast.Identifier, add: (key: string, entry: Member) => void): void {
    const k = this.kind;
    const parent = name.parent;
    if (parent.kind === k.ImportSpecifier) {
      this.clones.add((parent as Ast.ImportSpecifier).name.text);
      return;
    }
    // (`typeof cloneElement`, or a function of the project by that name: what is called by the name is indexed where it is called.)
    if (parent.kind === k.TypeQuery || parent.kind === k.FunctionDeclaration) return;
    let callee: Ast.Node = parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, name) ? parent : name;
    while (callee.parent.kind === k.ParenthesizedExpression) callee = callee.parent;
    const call = callee.parent;
    if (call.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, callee)) return add(CLONE, { member: name, holder: name });
    add(CLONE, { member: call, holder: call });
  }

  /**
   * The props this module's calls of `cloneElement(element, props, ...children)` may set on the element: an element's own
   * attributes do not say what its component gets when one of these reaches it (see `Places.clonesOf`).
   */
  clonedProps(): ClonedProps {
    if (this.cloned) return this.cloned;
    const k = this.kind;
    const names = new Set<string>();
    const at = new Map<string, Ast.Node>();
    let any: Ast.Node | undefined;
    for (const { member } of this.membersNamed(CLONE)) {
      // (A member the module writes under that name is no call: what calls it is not known to clone.)
      if (member.kind !== k.CallExpression) {
        if (member.kind === k.Identifier) any ??= member;
        continue;
      }
      const [element, props, ...children] = (member as Ast.CallExpression).arguments;
      const add = (name: string) => {
        names.add(name);
        if (!at.has(name)) at.set(name, member);
      };
      const typed = (node: Ast.Node) => {
        const type = this.typeAt(node);
        const { TypeFlags } = this.host.backend.sync;
        for (const each of type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]) {
          if (each.flags & (TypeFlags.Undefined | TypeFlags.Null | TypeFlags.BooleanLiteral)) continue;
          if (this.isLoose(each) || each.flags & TypeFlags.TypeParameter || this.checker.getIndexInfosOfType(each).length) any ??= member;
          else for (const property of this.checker.getPropertiesOfType(each)) add(property.name);
        }
      };
      if (children.length) add('children');
      if (element?.kind === k.SpreadElement || props?.kind === k.SpreadElement) any ??= member;
      if (!props || props.kind === k.SpreadElement) continue;
      const literal = this.skipOuter(props);
      if (literal.kind !== k.ObjectLiteralExpression) {
        typed(literal);
        continue;
      }
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) {
          typed((property as Ast.SpreadAssignment).expression);
          continue;
        }
        const key = (property as Ast.PropertyAssignment).name;
        const name = this.nameOfProperty(key);
        const several = name === undefined && key.kind === k.ComputedPropertyName ? this.computedNames((key as Ast.ComputedPropertyName).expression) : name === undefined ? undefined : [name];
        if (several) several.forEach(add);
        else any ??= member;
      }
    }
    return (this.cloned = { names, any, at });
  }

  /**
   * The members a call of a built-in writes onto its first argument, for `membersNamed`:
   * `Object.defineProperty(r, 'render', { value })` and `Reflect.defineProperty`,
   * `Object.defineProperties(r, { render: { value } })`, `Object.assign(r, { render })`, and
   * under `PROTOTYPE` the prototype `Object.setPrototypeOf(r, P)` and `Reflect.setPrototypeOf`
   * give it. A value the compiler cannot tell (a getter, a descriptor or source not written
   * out) is an entry without one; a name it cannot tell is under `ANY_MEMBER`.
   */
  protected builtinMemberWrites(call: Ast.CallExpression, settled = true): { name: string; entry: Member }[] {
    const k = this.kind;
    // (By the callee as written first: this is asked of every call of every module the index reads.)
    const callee = this.skipOuter(call.expression);
    const written = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
      : callee.kind === k.ElementAccessExpression ? this.literalKey((callee as Ast.ElementAccessExpression).argumentExpression) : undefined;
    if (written === undefined || !BUILTIN_WRITES.has(written)) return [];
    // (Unsettled, for the index: `Object` and `Reflect` as written, whether they are the globals asked of an entry when it is used, see `builtin`.)
    const receiver = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
    const spelled = receiver.kind === k.Identifier ? (receiver as Ast.Identifier).text : undefined;
    if (spelled !== 'Object' && spelled !== 'Reflect') return [];
    const member = { name: written };
    const object = spelled === 'Object';
    if (settled && !this.isGlobalObject(receiver, spelled)) return [];
    const [target, ...rest] = call.arguments;
    if (!target || target.kind === k.SpreadElement) return [];
    const out: { name: string; entry: Member }[] = [];
    const unknown = (name: string) => out.push({ name, entry: { member: call, holder: target } });
    // `{ value: f }`: f; `{ get() {...} }` or a descriptor not written out: unknown.
    const described = (name: string, descriptor: Ast.Node | undefined) => {
      const literal = descriptor && this.skipOuter(descriptor);
      if (literal?.kind !== k.ObjectLiteralExpression) return unknown(name);
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        const key = property.kind === k.SpreadAssignment ? undefined : this.nameOfProperty((property as Ast.PropertyAssignment).name);
        if (key === 'get' || key === 'set' || key === undefined) return unknown(name);
        if (key !== 'value') continue;
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : property;
        out.push({ name, entry: { member: call, holder: target, value } });
      }
    };
    // `{ render, done: f, ...more }`: each property it gives, and any name for a spread or a source not written out.
    const given = (source: Ast.Node, each: (name: string, value: Ast.Node) => void) => {
      let literal = this.skipOuter(source);
      // `Object.assign(View.prototype, replacement)` of a `const` of this module written out that nothing writes into.
      if (literal.kind === k.Identifier) {
        const variable = this.declarationOf(literal);
        const initializer = variable?.kind === k.VariableDeclaration && variable.getSourceFile().fileName === this.file &&
          this.isConstName((variable as Ast.VariableDeclaration).name) ? (variable as Ast.VariableDeclaration).initializer : undefined;
        if (initializer && this.skipOuter(initializer).kind === k.ObjectLiteralExpression && !this.assignedWrite(variable as Ast.VariableDeclaration)) {
          literal = this.skipOuter(initializer);
        }
      }
      if (literal.kind !== k.ObjectLiteralExpression) return unknown(ANY_MEMBER);
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        const name = property.kind === k.SpreadAssignment ? undefined : this.nameOfProperty((property as Ast.PropertyAssignment).name);
        if (name === undefined) {
          unknown(ANY_MEMBER);
          continue;
        }
        each(name, property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : property);
      }
    };
    if (member.name === 'defineProperty') {
      const name = rest[0] && this.literalKey(rest[0]);
      described(name ?? ANY_MEMBER, rest[1]);
    } else if (member.name === 'defineProperties' && object) {
      if (rest[0]) given(rest[0], (name, descriptor) => described(name, descriptor));
    } else if (member.name === 'assign' && object) {
      for (const source of rest) {
        if (source.kind === k.SpreadElement) unknown(ANY_MEMBER);
        else given(source, (name, value) => out.push({ name, entry: { member: call, holder: target, value } }));
      }
    } else if (member.name === 'setPrototypeOf' && rest[0]) {
      out.push({ name: PROTOTYPE, entry: { member: call, holder: target, value: rest[0] } });
    }
    return out;
  }

  /**
   * Whether a holder is a binding of an object made there (`const r = new Base()`, a literal)
   * that never leaves it: each use reads or writes a member of it (`r.render(todo)`,
   * `r.render = f`) or is what a built-in writes onto (`Object.defineProperty(r, ...)`).
   */
  /** Whether a call the index took for a built-in's write is one (`Object` is the global), answered once. */
  private globalWrite(call: Ast.CallExpression): Lazy<boolean> {
    let answer: boolean | undefined;
    return framed(() => (answer ??= this.builtinMemberWrites(call).length > 0));
  }

  private createdObject(holder: Ast.Node): Lazy<boolean> {
    let answer: boolean | undefined;
    return framed(() => (answer ??= this.objectCreateOf(holder) !== undefined));
  }

  /** The `Object.create(...)` a `const` of this module (of `file`) that `holder` names is made by. */
  private objectCreateOf(holder: Ast.Node, file = this.file): Ast.CallExpression | undefined {
    const k = this.kind;
    const node = this.skipOuter(holder);
    const declared = node.kind === k.Identifier && this.declarationOf(node);
    if (!declared || declared.kind !== k.VariableDeclaration || declared.getSourceFile().fileName !== file) return undefined;
    const { name, initializer } = declared as Ast.VariableDeclaration;
    return initializer && name.kind === k.Identifier && this.isConstName(name) ? this.objectCall(initializer, 'create') : undefined;
  }

  /** `Object.<name>(...)`, a call of the global's. */
  private objectCall(node: Ast.Node | undefined, name: string): Ast.CallExpression | undefined {
    const call = node && this.skipOuter(node);
    const member = call?.kind === this.kind.CallExpression && this.calleeMember((call as Ast.CallExpression).expression);
    return member && member.name === name && this.isGlobalObject(member.receiver, 'Object') ? call as Ast.CallExpression : undefined;
  }

  /**
   * Whether a call gives a copy of an object that object's own members, `const copy = Object.create(Object.getPrototypeOf(error));
   * Object.defineProperties(copy, Object.getOwnPropertyDescriptors(error))` (or `Object.assign(copy, error)`): a member of the
   * copy is the one the object holds under that name, so the call puts no function anywhere that was not there.
   */
  private clonesInto(call: Ast.CallExpression): Lazy<boolean> {
    const check = () => {
      const [target, source, more] = call.arguments;
      if (!target || !source || more) return false;
      const named = (node: Ast.Node | undefined) => {
        const name = node && this.skipOuter(node);
        const declaration = name?.kind === this.kind.Identifier ? this.declarationOf(name) as Ast.VariableDeclaration | undefined : undefined;
        return declaration && declaration.name?.kind === this.kind.Identifier &&
          !this.assignedWrite(declaration) && !this.writesOf(declaration.name).length ? declaration : undefined;
      };
      const from = named(this.objectCall(call, 'defineProperties') ? this.objectCall(source, 'getOwnPropertyDescriptors')?.arguments[0]
        : this.objectCall(call, 'assign') && source);
      if (!from) return false;
      const made = this.objectCreateOf(target);
      return made?.arguments.length === 1 && same(named(this.objectCall(made.arguments[0], 'getPrototypeOf')?.arguments[0]), from);
    };
    let answer: boolean | undefined;
    return framed(() => (answer ??= check()));
  }

  private stays(holder: Ast.Node): Lazy<boolean> {
    let answer: boolean | undefined;
    return framed(() => (answer ??= this.staysLocal(holder)));
  }

  private staysLocal(holder: Ast.Node): boolean {
    const k = this.kind;
    const node = this.skipOuter(holder);
    if (node.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return false;
    const variable = declaration as Ast.VariableDeclaration;
    const made = variable.initializer && this.skipOuter(variable.initializer);
    if (!made || (made.kind !== k.NewExpression && made.kind !== k.ObjectLiteralExpression) || variable.name.kind !== k.Identifier) return false;
    if (this.exportedAs(variable) !== undefined) return false;
    const name = (variable.name as Ast.Identifier).text;
    let stays = true;
    const visit = (at: Ast.Node): void => {
      if (!stays) return;
      if (at.kind === k.Identifier && (at as Ast.Identifier).text === name && !same(at, variable.name) && same(this.declarationOf(at), variable)) {
        let use: Ast.Node = at;
        while (use.parent && this.isWrapper(use.parent)) use = use.parent;
        const parent = use.parent;
        const member = parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) && same((parent as Ast.PropertyAccessExpression).expression, use);
        const written = parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], use) &&
          this.builtinMemberWrites(parent as Ast.CallExpression).length > 0;
        if (!member && !written) stays = false;
        return;
      }
      at.forEachChild(visit);
    };
    (variable.parent?.parent?.parent ?? this.sourceFile).forEachChild(visit);
    return stays;
  }

  /**
   * The member name a node writes onto a value, as `membersNamed` indexes it: the target of an
   * assignment (`r.render = f`), or a built-in's write (`Object.defineProperty(r, 'render', ...)`,
   * `PROTOTYPE` for `Object.setPrototypeOf`, `ANY_MEMBER` for a name it cannot tell, see `builtinMemberWrites`).
   */
  protected memberWrite(node: Ast.Node): string | undefined {
    const k = this.kind;
    if (node.kind === k.CallExpression) {
      const writes = this.builtinMemberWrites(node as Ast.CallExpression);
      return writes.some((write) => write.name === ANY_MEMBER) ? 'a member' : writes[0]?.name;
    }
    const parent = node.parent;
    if (!parent || !this.isAssignment(parent) || !same(this.skipOuter(parent.left), node)) return undefined;
    return this.calleeMember(node)?.name ?? 'a member';
  }

  /** The member write `value` is the value of (`r.render = value`), for errors about what it puts there. */
  protected writtenOnto(value: Ast.Node): Ast.BinaryExpression | undefined {
    let node: Ast.Node = value;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    if (!parent || !this.isAssignment(parent) || !same(parent.right, node)) return undefined;
    const left = this.skipOuter(parent.left);
    return left.kind === this.kind.PropertyAccessExpression || left.kind === this.kind.ElementAccessExpression ? parent as Ast.BinaryExpression : undefined;
  }

  /**
   * What the project writes onto an instance of a class it makes (`new Base()`) under a member
   * name, after it is made: onto the prototype of its class or one it extends
   * (`Card.prototype.render = f`, in any module), onto the binding that holds it, when that is
   * `binding` (`r.render = f`, `Object.defineProperty(r, 'render', { value: f })`,
   * `Object.assign(r, { render })`, see `builtinMemberWrites`), and onto a value the compiler does not
   * follow to where it is made (a parameter, `this.r`) whose type it may be, matched as
   * `memberImplementations` matches implementations. A prototype set on it gives what that
   * holds (`Object.setPrototypeOf(r, Derived.prototype)`, `r.__proto__ = proto`). `unknown`: a
   * write whose value the compiler cannot tell.
   */
  protected writtenMembers(instance: Ast.NewExpression, name: string, depth: number, binding?: Ast.Node, own = false): PropertyValues {
    const k = this.kind;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    // Any module may write one, also one this module does not reach through imports (see `Compiler.dependencyOf`).
    this.typeDispatched = true;
    // (The checker is asked nothing where the project writes no such member: most calls on an instance.)
    const isWrite = (entry: Member) => entry.member.kind === k.PropertyAccessExpression || entry.member.kind === k.ElementAccessExpression ||
      (entry.member.kind === k.CallExpression && entry.builtin?.() !== false);
    const entries = [...this.host.membersNamed(name), ...this.host.membersNamed(PROTOTYPE), ...this.host.membersNamed(ANY_MEMBER)].filter(isWrite);
    if (!entries.length) return none;
    const type = this.withoutNullish(this.typeAt(instance));
    if (this.isLoose(type)) return none;
    const chain = this.classesOf(this.skipOuter(instance.expression));
    // Where each applies: the prototype of a class, a binding, or any value of a type.
    const scoped = entries.map((entry): { entry: Member; classes?: readonly Ast.ClassLikeDeclaration[]; declared?: Ast.Node; onPrototype?: boolean } => {
      const holder = this.skipOuter(entry.holder);
      const access = this.calleeMember(holder);
      // `View.prototype`: that class's. (`C.prototype` of a parameter or a loop's binding, `for (const C of [View, Other])`:
      // the prototype of any class of its type, below.)
      if (access?.name === 'prototype') {
        const classes = this.classesOf(this.skipOuter(access.receiver));
        if (classes.length) return { entry, classes, onPrototype: true };
        return { entry, onPrototype: true };
      }
      // A binding that holds an object made there (`const r = new Base()`): its writes are its own. An alias (`const s = r`)
      // or anything else may be any value of its type.
      const declared = holder.kind === k.Identifier ? this.declarationOf(holder) : undefined;
      const made = declared?.kind === k.VariableDeclaration && (declared as Ast.VariableDeclaration).initializer &&
        this.skipOuter((declared as Ast.VariableDeclaration).initializer!);
      if (made && (made.kind === k.NewExpression || made.kind === k.ObjectLiteralExpression)) return { entry, declared };
      return { entry };
    });
    const typed = scoped.filter((scope) => !scope.classes && !scope.declared);
    const key = `${name}:${type.id}`;
    const byType = this.host.writesByType.get(key, () => {
      const holders = typed.map(({ entry }) => this.withoutNullish(this.typeAt(this.skipOuter(entry.holder))));
      const assignable = this.host.batch(holders.map((holder) => this.checker.isTypeAssignableTo.gen(holder, type)));
      // (A value whose type says nothing, `any`, is any value: not taken for one of this type; but a prototype of one,
      // `(C as any).prototype.render = f`, may be this class's: what it writes is unknown, see below.)
      return {
        values: typed.filter((_, index) => assignable[index] && !this.isLoose(holders[index]!)).map(({ entry }) => entry.member),
        loose: typed.filter((scope, index) => scope.onPrototype && this.isLoose(holders[index]!)).map(({ entry }) => entry.member),
      };
    });
    const out: PropertyValues = { ...none };
    for (const { entry, classes, declared, onPrototype } of scoped) {
      const loose = byType.loose?.some((member) => same(member, entry.member));
      const applies = classes ? classes.length > 0 && chain.some((cls) => same(cls, classes[0]!))
        : declared ? !!binding && same(declared, binding)
        : loose || byType.values.some((member) => same(member, entry.member));
      if (!applies) continue;
      const named = entry.member.kind === k.CallExpression ? undefined : this.calleeMember(entry.member)?.name;
      const prototype = named === PROTOTYPE || (entry.member.kind === k.CallExpression && this.calleeMember((entry.member as Ast.CallExpression).expression)?.name === 'setPrototypeOf');
      // An instance's own field is what it holds, whatever is written onto a prototype, its own or one it is given.
      if (own && (onPrototype || prototype)) continue;
      if (loose) {
        out.unknown ??= entry.member;
        continue;
      }
      if (!prototype) {
        if (entry.value) out.values.push(entry.value);
        else out.unknown ??= entry.member;
        continue;
      }
      const held = this.prototypeHolds(entry, name, depth);
      out.values.push(...held.values);
      if (held.unknown) out.unknown ??= held.unknown;
    }
    return out;
  }

  /**
   * What a prototype set on a value (`Object.setPrototypeOf(r, P)`, `Reflect.setPrototypeOf`, `r.__proto__ = P`)
   * holds under a member name: of `Derived.prototype`, what an instance of Derived holds there; of an object written
   * out, what it holds; of `null`, nothing. `unknown` (the write) for anything else.
   */
  private prototypeHolds(entry: Member, name: string, depth: number): { values: Ast.Node[]; unknown?: Ast.Node } {
    const k = this.kind;
    const proto = entry.value && this.skipOuter(entry.value);
    if (!proto || proto.kind === k.NullKeyword) return { values: [] };
    const access = this.calleeMember(proto);
    const held = access?.name === 'prototype' ? this.classMember(this.classesOf(this.skipOuter(access.receiver)), name) : undefined;
    if (held === 'unknown') return { values: [], unknown: entry.member };
    if (held) return { values: Array.isArray(held) ? [...held] : [held as Ast.Node] };
    const found = this.propertyValues(proto, name, depth + 1);
    return { values: [...found.values], unknown: found.unknown || found.params.length || !found.values.length ? entry.member : undefined };
  }

  /** The functions a member of the index holds: a method; what a field, property or assignment holds (`callbacksIn`); an accessor or parameter property is something unknown. */
  memberFunctions(entry: Member): Passed {
    const k = this.kind;
    const node = entry.member;
    // A built-in's write whose value is not written out (`{ get() {...} }`): unknown.
    if (node.kind === k.CallExpression && !entry.value) return { fns: [], params: [], unknown: node };
    if (node.kind === k.MethodDeclaration) {
      const fn = this.implementationOf(node as FnNode);
      // An abstract method, or an overload signature without an implementation, runs nothing of its own.
      return { fns: fn?.body ? [fn] : [], params: [] };
    }
    // A getter: what it returns. (One returning what a setter keeps, `this.#render`, returns a field: unknown.)
    if (node.kind === k.GetAccessor) {
      const returned = this.returnedExpressions(node as Ast.GetAccessorDeclaration);
      if (!returned) return { fns: [], params: [], unknown: node };
      const found: Passed & { unknown?: Ast.Node } = { fns: [], params: [] };
      for (const value of returned) this.callbacksIn(value, found);
      return { fns: [...found.fns], params: [...found.params], unknown: found.unknown };
    }
    if (node.kind === k.Parameter) return { fns: [], params: [], unknown: node };
    if (node.kind === k.SetAccessor || !entry.value) return { fns: [], params: [] };
    // A value that is no function (`count = 0`, a string): nothing to run.
    if (!this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(entry.value))).length) return { fns: [], params: [] };
    const found = this.callbacksIn(entry.value);
    return { fns: [...found.fns], params: [...found.params], unknown: found.unknown };
  }
}
