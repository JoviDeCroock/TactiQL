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
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isFnNode, isWrapper, literalKey, skipOuter } from '../syntax-helpers.ts';
import { declarationOf, prefetchTypes, symbolAt, typeAt } from '../checker-access.ts';
import { constraintOf, withoutNullish } from './expected-types.ts';
import { isLoose } from '../packages/selected-types.ts';
import { implementationOf } from '../fragment-arguments.ts';
import { callbacksIn } from './bound-callbacks.ts';
import { paramPathOf } from './parameter-paths.ts';
import { isAssignment, isConstName, writesOf } from '../bindings/assignments.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { computedNames } from '../places/passed-arguments.ts';
import { isGlobalObject, propertyValues } from '../spreads/held-values.ts';
import { assignedWrite } from '../spreads/list-writes.ts';
import { patternSources, placesWritten, valuesPut } from '../written-places.ts';
import { exportedAs } from '../ambient-values.ts';
import { classMember, classesOf } from '../places/called-classes.ts';
import { returnedExpressions } from '../spreads/returned-items.ts';

/**
 * The functions a call of a member of a class, interface or object type of the project
 * may run (`base.render(todo)`, `this.draw(todo)`): the one the checker resolves, and
 * the member of that name of every class, object literal or assignment of the project
 * whose holder is of the receiver's type (an override in a subclass, a class or object
 * implementing an interface). Something it cannot tell (a getter, a parameter property,
 * a function out of sight), or an interface's or abstract member nothing implements, is
 * `unknown`. Undefined for any other callee.
 */
export function memberImplementations(mod: ModuleAnalysis, callee: Ast.Node): Passed | undefined {
  const k = mod.kind;
  const member = calleeMember(mod, callee);
  if (member?.name === undefined || member.receiver.kind === k.SuperKeyword) return undefined;
  const declarations: (Ast.Node | undefined)[] = (symbolAt(mod, member.nameNode)?.declarations ?? []).map((handle) => !isExternalPath(handle.path) ? handle.resolve() : undefined);
  const typed = declarations.filter((declaration): declaration is Ast.Node => {
    const parent = declaration?.parent;
    return !!parent && (parent.kind === k.ClassDeclaration || parent.kind === k.ClassExpression || parent.kind === k.InterfaceDeclaration || parent.kind === k.TypeLiteral);
  });
  if (!typed.length) return undefined;
  const receiver = constraintOf(mod, withoutNullish(mod, typeAt(mod, member.receiver)));
  // A cast can give a loose object the type of a class without giving it
  // the class's methods. What the checker names then need not be what runs.
  if (isLoose(mod, receiver)) {
    const methods = typed.filter((declaration): declaration is FnNode => isFnNode(mod, declaration) && !!declaration.body);
    return methods.length ? { fns: methods, params: [], unknown: member.receiver } : undefined;
  }
  const key = `${keyOf(callee)}`;
  // A call that gets every implementation of the project depends on modules it does not reach through imports, which may add
  // or drop one (see `Compiler.dependencyOf`).
  const dispatched = (passed: Passed | undefined) => {
    if (passed) mod.typeDispatched = true;
    return passed;
  };
  if (mod.implementations.has(key)) return dispatched(mod.implementations.get(key));
  // Once per member and receiver type in the project: every call of `render` on a `Cell` shares the answer.
  const inTest = mod.host.testOnlyForDispatch(mod.file);
  // A copy may escape and stand in for an instance. A write to the copy
  // cannot change the named class itself, even when the copy is typed any.
  const dynamic = mod.host.membersNamed(ANY_MEMBER);
  const distinct = dynamic.some((write) => write.created?.()) && classReceiver(mod, member.receiver);
  const byType = `${member.name}:${receiver.id}:${typed.map((declaration) => keyOf(declaration)).join(',')}:${inTest}:${distinct}`;
  const name = member.name;
  const { value: known, partial } = mod.host.implementationsByType.get(byType, name, () => {
    const out: Passed = { fns: [], params: [] };
    // (By key: hundreds of classes can have a member of one name, and every receiver type asks for all of them.)
    const added = new Set<string>();
    const shaped = new Set<string>();
    const add = (fn: FnNode) => {
      if (added.size !== added.add(keyOf(fn)).size) out.fns.push(fn);
    };
    for (const declaration of typed) {
      const fn = isFnNode(mod, declaration) ? implementationOf(mod, declaration) : undefined;
      if (fn?.body) add(fn);
      else if (declaration.kind === k.PropertyDeclaration || declaration.kind === k.GetAccessor) {
        // `render = (todo: Todo) => ...`: what the field holds.
        const found = mod.host.memberFunctions({ member: declaration, holder: declaration.parent!, value: (declaration as Ast.PropertyDeclaration).initializer });
        for (const other of found.fns) add(other);
        out.params.push(...found.params);
        out.unknown ??= found.unknown;
      }
    }
    // The holders' types and whether each is the receiver's, in two round trips for all of them.
    // A class or object only test files make never reaches code other modules run (outside tests: a test's own call sees them).
    // (Also what a built-in writes under a name the compiler cannot tell: `Object.defineProperty(r, key, ...)`; not
    // a write onto an object that never leaves its binding, which only a call on that binding sees: see `writtenMembers`.)
    const candidates = [...mod.host.membersNamed(name), ...dynamic].filter((candidate) => !(distinct && candidate.created?.()) &&
      !typed.some((declaration) => same(declaration, candidate.member)) &&
      (inTest || !mod.host.testOnlyForDispatch(candidate.holder.getSourceFile().fileName)) && !candidate.local?.());
    prefetchTypes(mod, candidates.filter((candidate) => !candidate.isStatic && candidate.holder.kind !== k.ClassExpression).map((candidate) => candidate.holder));
    const holders = candidates.map((candidate) => holderType(mod, candidate));
    const checked = holders.map((holder, index) => ({ holder, index })).filter((entry): entry is { holder: Sync.Type; index: number } => !!entry.holder);
    const assignable = mod.host.batch(checked.map(({ holder }) => mod.checker.isTypeAssignableTo.gen(holder, receiver)));
    const admitted = new Set(checked.filter((_, at) => assignable[at]).map(({ index }) => index));
    for (const [index, candidate] of candidates.entries()) {
      if (!admitted.has(index)) continue;
      const found = mod.host.memberFunctions(candidate);
      for (const fn of found.fns) {
        if (!added.has(keyOf(fn)) || shaped.has(keyOf(fn))) {
          shaped.add(keyOf(fn));
          (out.shaped ??= []).push({ fn, at: candidate });
        }
        add(fn);
      }
      out.params.push(...found.params);
      out.unknown ??= found.unknown;
    }
    // A prototype set on a value of the receiver's type, in any module (`Object.setPrototypeOf(shared, Done.prototype)` of an
    // instance another module exports, `r.__proto__ = proto` in a function given one): what it holds under the name runs too.
    // (A value whose type says nothing, `any`, is any value: not taken for one of this type.)
    const prototypes = mod.host.membersNamed(PROTOTYPE).filter((candidate) =>
      (candidate.member.kind !== k.CallExpression || candidate.builtin?.() !== false) &&
      (inTest || !mod.host.testOnlyForDispatch(candidate.holder.getSourceFile().fileName)) && !candidate.local?.());
    if (prototypes.length) {
      const set = prototypes.map((candidate) => withoutNullish(mod, typeAt(mod, skipOuter(mod, candidate.holder))));
      const onType = mod.host.batch(set.map((holder) => mod.checker.isTypeAssignableTo.gen(holder, receiver)));
      for (const [index, candidate] of prototypes.entries()) {
        if (!onType[index] || isLoose(mod, set[index]!)) continue;
        const held = prototypeHolds(mod, candidate, name, 0);
        for (const value of held.values) {
          const found = callbacksIn(mod, value);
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
  if (!partial) mod.implementations.set(key, known);
  return dispatched(known);
}

/**
 * Whether the place following a receiver stopped at is an object whose type was given up there: a parameter typed `any` or
 * `object` (`function track(x: any) { log(x); return x; }`) or an object `Object.create` makes of
 * another's prototype. What a call outside the project gives as `any` (`JSON.parse(text) as View`) is taken for what it is said to be.
 */
export function hiddenByAny(mod: ModuleAnalysis, place: Ast.Node): boolean {
  const node = skipOuter(mod, place);
  // (Not a type parameter: `function track<T>(x: T): T` keeps the type of what it is given.)
  const type = typeAt(mod, node);
  if (!isLoose(mod, type) || type.flags & mod.host.backend.sync.TypeFlags.TypeParameter) return false;
  // (`Object.create(Base.prototype)` says which class it is.)
  const made = objectCall(mod, node, 'create') ?? objectCreateOf(mod, node, node.getSourceFile().fileName);
  if (made) return made.arguments.length !== 1 || calleeMember(mod, made.arguments[0]!)?.name !== 'prototype';
  return node.kind === mod.kind.Identifier && declarationOf(mod, node)?.kind === mod.kind.Parameter;
}

/** Object.create returns a new object, never the named class itself. */
function classReceiver(mod: ModuleAnalysis, receiver: Ast.Node): boolean {
  const k = mod.kind;
  if (receiver.kind !== k.Identifier) return false;
  const declaration = declarationOf(mod, receiver);
  return declaration?.kind === k.ClassDeclaration && !isExternalPath(declaration.getSourceFile().fileName) &&
    !(declaration as Ast.ClassDeclaration).modifiers?.some((m) => m.kind === k.Decorator || m.kind === k.DeclareKeyword);
}

/**
 * Whether a call of a member is one of every implementation of the receiver's type
 * (`memberImplementations`) rather than of what callers pass for a parameter: a method or
 * field of a class, called on a parameter (`base.render(todo)`), which an exported
 * function may be given by a caller out of sight.
 */
export function dispatchesByType(mod: ModuleAnalysis, callee: Ast.Node): boolean {
  return classMethodCall(mod, callee) && !!paramPathOf(mod, callee) && !!memberImplementations(mod, callee);
}

/** Whether a callee is a member declared by a class of the project (`base.render`, `this.draw`). */
export function classMethodCall(mod: ModuleAnalysis, callee: Ast.Node): boolean {
  const k = mod.kind;
  const member = calleeMember(mod, callee);
  if (member?.name === undefined || member.receiver.kind === k.SuperKeyword) return false;
  return (symbolAt(mod, member.nameNode)?.declarations ?? []).some((handle) => {
    if (isExternalPath(handle.path)) return false;
    const parent = handle.resolve()?.parent;
    return !!parent && (parent.kind === k.ClassDeclaration || parent.kind === k.ClassExpression);
  });
}

/** The type of what holds a member of the index: a class's instances (its constructor, for a static member), an object literal, the object an assignment writes to. */
export function holderType(mod: ModuleAnalysis, candidate: Member): Sync.Type | undefined {
  const k = mod.kind;
  const holder = candidate.holder;
  if (holder.kind === k.ClassDeclaration || holder.kind === k.ClassExpression) {
    const name = (holder as Ast.ClassDeclaration).name;
    // A static member: the class itself (`typeof Fmt`), the type of its name as a value.
    if (candidate.isStatic) {
      const symbol = name && symbolAt(mod, name);
      return symbol ? mod.checker.getTypeOfSymbol(symbol) : undefined;
    }
    // A class expression (`const Done = class extends Base {}`, a mixin's `return class extends base {}`)
    // types as its constructor: its instances are what that makes.
    if (holder.kind === k.ClassExpression) {
      const [made] = mod.checker.getSignaturesOfType(typeAt(mod, holder), mod.host.backend.sync.SignatureKind.Construct);
      return made ? mod.checker.getReturnTypeOfSignature(made) : undefined;
    }
    return typeAt(mod, holder);
  }
  return withoutNullish(mod, typeAt(mod, holder));
}

/**
 * Every member this module writes under a name, for the project's index (`Host.membersNamed`):
 * methods, fields, accessors and parameter properties of classes; properties and methods of
 * object literals; assignments to a property (`registry.cell = fn`, `registry['cell'] = fn`, `[registry.cell] = [fn]`).
 */
export function membersNamed(mod: ModuleAnalysis, name: string): readonly Member[] {
  if (!mod.members) {
    const k = mod.kind;
    const entries: [string | Ast.Node, Member][] = [];
    const computed: Ast.Node[] = [];
    const add = (key: string | Ast.Node | undefined, entry: Member) => {
      if (key === undefined) return;
      if (typeof key !== 'string' && key.kind === k.ComputedPropertyName) {
        const expression = skipOuter(mod, (key as Ast.ComputedPropertyName).expression);
        if (expression.kind === k.Identifier || expression.kind === k.PropertyAccessExpression) computed.push(expression);
      }
      entries.push([key, entry]);
    };
    // `[registry.cell] = [fn]`, `for (registry.cell of fns)`: each member written, with each value it may get.
    const addPattern = (node: Ast.Node) => {
      for (const place of placesWritten(mod, node)) {
        const access = calleeMember(mod, place);
        if (!access) continue;
        const local = staysPut(mod, access.receiver);
        for (const value of valuesPut(mod, place) ?? [undefined]) {
          const entry: Member = { member: place, holder: access.receiver, local, ...(value ? { value } : {}) };
          if (access.name === undefined) mod.computedWrites.push(entry);
          else add(access.name, entry);
        }
      }
    };
    const clone = mod.sourceFile.text.includes(CLONE);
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
      } else if (isAssignment(mod, node)) {
        const left = skipOuter(mod, node.left);
        const access = calleeMember(mod, left);
        if (access) {
          const entry = { member: left, holder: access.receiver, value: node.right, local: staysPut(mod, access.receiver) };
          if (access.name === undefined) mod.computedWrites.push(entry);
          else add(access.name, entry);
        } else addPattern(node);
      } else if (node.kind === k.ForOfStatement) {
        addPattern(node);
      } else if (clone && node.kind === k.Identifier && mod.clones.has((node as Ast.Identifier).text)) {
        indexClone(mod, node as Ast.Identifier, add);
      } else if (node.kind === k.CallExpression) {
        for (const write of builtinMemberWrites(mod, node as Ast.CallExpression, false)) {
          const global = globalWrite(mod, node as Ast.CallExpression);
          const stays = staysPut(mod, write.entry.holder);
          const entry = { ...write.entry, builtin: global, local: framed(() => !global() || stays()) };
          if (write.name === ANY_MEMBER) {
            entry.created = createdObject(mod, entry.holder);
            const clones = clonesInto(mod, node as Ast.CallExpression);
            entry.local = framed(() => !global() || stays() || clones());
          }
          add(write.name, entry);
        }
      }
      node.forEachChild(visit);
    };
    mod.sourceFile.forEachChild(visit);
    // A lookup can reach a module before prepare runs. Ask about its computed
    // keys together, then index them in source order alongside the plain names.
    if (computed.length > 1) prefetchTypes(mod, computed);
    const all = new Map<string, Member[]>();
    for (const [key, entry] of entries) {
      const named = typeof key === 'string' ? key : nameOfProperty(mod, key);
      if (named === undefined) continue;
      const list = all.get(named) ?? [];
      list.push(entry);
      all.set(named, list);
    }
    mod.members = all;
  }
  return mod.members.get(name) ?? [];
}

/** Indexes a use of `cloneElement` under its name: a call, with the props it sets, or a use as a value, which may set any. */
function indexClone(mod: ModuleAnalysis, name: Ast.Identifier, add: (key: string, entry: Member) => void): void {
  const k = mod.kind;
  const parent = name.parent;
  if (parent.kind === k.ImportSpecifier) {
    mod.clones.add((parent as Ast.ImportSpecifier).name.text);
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
export function clonedProps(mod: ModuleAnalysis): ClonedProps {
  if (mod.cloned) return mod.cloned;
  const k = mod.kind;
  const names = new Set<string>();
  const at = new Map<string, Ast.Node>();
  let any: Ast.Node | undefined;
  for (const { member } of membersNamed(mod, CLONE)) {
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
      const type = typeAt(mod, node);
      const { TypeFlags } = mod.host.backend.sync;
      for (const each of type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]) {
        if (each.flags & (TypeFlags.Undefined | TypeFlags.Null | TypeFlags.BooleanLiteral)) continue;
        if (isLoose(mod, each) || each.flags & TypeFlags.TypeParameter || mod.checker.getIndexInfosOfType(each).length) any ??= member;
        else for (const property of mod.checker.getPropertiesOfType(each)) add(property.name);
      }
    };
    if (children.length) add('children');
    if (element?.kind === k.SpreadElement || props?.kind === k.SpreadElement) any ??= member;
    if (!props || props.kind === k.SpreadElement) continue;
    const literal = skipOuter(mod, props);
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
      const name = nameOfProperty(mod, key);
      const several = name === undefined && key.kind === k.ComputedPropertyName ? computedNames(mod, (key as Ast.ComputedPropertyName).expression) : name === undefined ? undefined : [name];
      if (several) several.forEach(add);
      else any ??= member;
    }
  }
  return (mod.cloned = { names, any, at });
}

/**
 * The members a call of a built-in writes onto its first argument, for `membersNamed`:
 * `Object.defineProperty(r, 'render', { value })` and `Reflect.defineProperty`,
 * `Object.defineProperties(r, { render: { value } })`, `Object.assign(r, { render })`, and
 * under `PROTOTYPE` the prototype `Object.setPrototypeOf(r, P)` and `Reflect.setPrototypeOf`
 * give it. A value the compiler cannot tell (a getter, a descriptor or source not written
 * out) is an entry without one; a name it cannot tell is under `ANY_MEMBER`.
 */
export function builtinMemberWrites(mod: ModuleAnalysis, call: Ast.CallExpression, settled = true): { name: string; entry: Member }[] {
  const k = mod.kind;
  // (By the callee as written first: this is asked of every call of every module the index reads.)
  const callee = skipOuter(mod, call.expression);
  const written = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
    : callee.kind === k.ElementAccessExpression ? literalKey(mod, (callee as Ast.ElementAccessExpression).argumentExpression) : undefined;
  if (written === undefined || !BUILTIN_WRITES.has(written)) return [];
  // (Unsettled, for the index: `Object` and `Reflect` as written, whether they are the globals asked of an entry when it is used, see `builtin`.)
  const receiver = skipOuter(mod, (callee as Ast.PropertyAccessExpression).expression);
  const spelled = receiver.kind === k.Identifier ? (receiver as Ast.Identifier).text : undefined;
  if (spelled !== 'Object' && spelled !== 'Reflect') return [];
  const object = spelled === 'Object';
  if (settled && !isGlobalObject(mod, receiver, spelled)) return [];
  const [target, ...rest] = call.arguments;
  if (!target || target.kind === k.SpreadElement) return [];
  const out: { name: string; entry: Member }[] = [];
  const unknown = (name: string) => out.push({ name, entry: { member: call, holder: target } });
  // `{ value: f }`: f; `{ get() {...} }` or a descriptor not written out: unknown.
  const described = (name: string, descriptor: Ast.Node | undefined) => {
    const literal = descriptor && skipOuter(mod, descriptor);
    if (literal?.kind !== k.ObjectLiteralExpression) return unknown(name);
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      const key = property.kind === k.SpreadAssignment ? undefined : nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
      if (key === 'get' || key === 'set' || key === undefined) return unknown(name);
      if (key !== 'value') continue;
      const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : property;
      out.push({ name, entry: { member: call, holder: target, value } });
    }
  };
  // `{ render, done: f, ...more }`: each property it gives, and any name for a spread or a source not written out.
  const given = (source: Ast.Node, each: (name: string, value: Ast.Node) => void) => {
    let literal = skipOuter(mod, source);
    // `Object.assign(View.prototype, replacement)` of a `const` of this module written out that nothing writes into.
    if (literal.kind === k.Identifier) {
      const variable = declarationOf(mod, literal);
      const initializer = variable?.kind === k.VariableDeclaration && variable.getSourceFile().fileName === mod.file &&
        isConstName(mod, (variable as Ast.VariableDeclaration).name) ? (variable as Ast.VariableDeclaration).initializer : undefined;
      if (initializer && skipOuter(mod, initializer).kind === k.ObjectLiteralExpression && !assignedWrite(mod, variable as Ast.VariableDeclaration)) {
        literal = skipOuter(mod, initializer);
      }
    }
    if (literal.kind !== k.ObjectLiteralExpression) return unknown(ANY_MEMBER);
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      const name = property.kind === k.SpreadAssignment ? undefined : nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
      if (name === undefined) {
        unknown(ANY_MEMBER);
        continue;
      }
      each(name, property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : property);
    }
  };
  if (written === 'defineProperty') {
    const name = rest[0] && literalKey(mod, rest[0]);
    described(name ?? ANY_MEMBER, rest[1]);
  } else if (written === 'defineProperties' && object) {
    if (rest[0]) given(rest[0], (name, descriptor) => described(name, descriptor));
  } else if (written === 'assign' && object) {
    for (const source of rest) {
      if (source.kind === k.SpreadElement) unknown(ANY_MEMBER);
      else given(source, (name, value) => out.push({ name, entry: { member: call, holder: target, value } }));
    }
  } else if (written === 'setPrototypeOf' && rest[0]) {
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
function globalWrite(mod: ModuleAnalysis, call: Ast.CallExpression): Lazy<boolean> {
  let answer: boolean | undefined;
  return framed(() => (answer ??= builtinMemberWrites(mod, call).length > 0));
}

function createdObject(mod: ModuleAnalysis, holder: Ast.Node): Lazy<boolean> {
  let answer: boolean | undefined;
  return framed(() => (answer ??= objectCreateOf(mod, holder) !== undefined));
}

/** The `Object.create(...)` a `const` of this module (of `file`) that `holder` names is made by. */
function objectCreateOf(mod: ModuleAnalysis, holder: Ast.Node, file = mod.file): Ast.CallExpression | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, holder);
  const declared = node.kind === k.Identifier && declarationOf(mod, node);
  if (!declared || declared.kind !== k.VariableDeclaration || declared.getSourceFile().fileName !== file) return undefined;
  const { name, initializer } = declared as Ast.VariableDeclaration;
  return initializer && name.kind === k.Identifier && isConstName(mod, name) ? objectCall(mod, initializer, 'create') : undefined;
}

/** `Object.<name>(...)`, a call of the global's. */
function objectCall(mod: ModuleAnalysis, node: Ast.Node | undefined, name: string): Ast.CallExpression | undefined {
  const call = node && skipOuter(mod, node);
  const member = call?.kind === mod.kind.CallExpression && calleeMember(mod, (call as Ast.CallExpression).expression);
  return member && member.name === name && isGlobalObject(mod, member.receiver, 'Object') ? call as Ast.CallExpression : undefined;
}

/**
 * Whether a call gives a copy of an object that object's own members, `const copy = Object.create(Object.getPrototypeOf(error));
 * Object.defineProperties(copy, Object.getOwnPropertyDescriptors(error))` (or `Object.assign(copy, error)`): a member of the
 * copy is the one the object holds under that name, so the call puts no function anywhere that was not there.
 */
function clonesInto(mod: ModuleAnalysis, call: Ast.CallExpression): Lazy<boolean> {
  const check = () => {
    const [target, source, more] = call.arguments;
    if (!target || !source || more) return false;
    const named = (node: Ast.Node | undefined) => {
      const name = node && skipOuter(mod, node);
      const declaration = name?.kind === mod.kind.Identifier ? declarationOf(mod, name) as Ast.VariableDeclaration | undefined : undefined;
      return declaration && declaration.name?.kind === mod.kind.Identifier &&
        !assignedWrite(mod, declaration) && !writesOf(mod, declaration.name).length ? declaration : undefined;
    };
    const from = named(objectCall(mod, call, 'defineProperties') ? objectCall(mod, source, 'getOwnPropertyDescriptors')?.arguments[0]
      : objectCall(mod, call, 'assign') && source);
    if (!from) return false;
    const made = objectCreateOf(mod, target);
    return made?.arguments.length === 1 && same(named(objectCall(mod, made.arguments[0], 'getPrototypeOf')?.arguments[0]), from);
  };
  let answer: boolean | undefined;
  return framed(() => (answer ??= check()));
}

function staysPut(mod: ModuleAnalysis, holder: Ast.Node): Lazy<boolean> {
  let answer: boolean | undefined;
  return framed(() => (answer ??= staysLocal(mod, holder)));
}

function staysLocal(mod: ModuleAnalysis, holder: Ast.Node): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, holder);
  if (node.kind !== k.Identifier) return false;
  const declaration = declarationOf(mod, node);
  if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== mod.file) return false;
  const variable = declaration as Ast.VariableDeclaration;
  const made = variable.initializer && skipOuter(mod, variable.initializer);
  if (!made || (made.kind !== k.NewExpression && made.kind !== k.ObjectLiteralExpression) || variable.name.kind !== k.Identifier) return false;
  if (exportedAs(mod, variable) !== undefined) return false;
  const name = (variable.name as Ast.Identifier).text;
  let stays = true;
  const visit = (at: Ast.Node): void => {
    if (!stays) return;
    if (at.kind === k.Identifier && (at as Ast.Identifier).text === name && !same(at, variable.name) && same(declarationOf(mod, at), variable)) {
      let use: Ast.Node = at;
      while (use.parent && isWrapper(mod, use.parent)) use = use.parent;
      const parent = use.parent;
      const member = parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) && same((parent as Ast.PropertyAccessExpression).expression, use);
      const written = parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], use) &&
        builtinMemberWrites(mod, parent as Ast.CallExpression).length > 0;
      if (!member && !written) stays = false;
      return;
    }
    at.forEachChild(visit);
  };
  (variable.parent?.parent?.parent ?? mod.sourceFile).forEachChild(visit);
  return stays;
}

/**
 * The member name a node writes onto a value, as `membersNamed` indexes it: the target of an
 * assignment (`r.render = f`), or a built-in's write (`Object.defineProperty(r, 'render', ...)`,
 * `PROTOTYPE` for `Object.setPrototypeOf`, `ANY_MEMBER` for a name it cannot tell, see `builtinMemberWrites`).
 */
export function memberWrite(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  if (node.kind === k.CallExpression) {
    const writes = builtinMemberWrites(mod, node as Ast.CallExpression);
    return writes.some((write) => write.name === ANY_MEMBER) ? 'a member' : writes[0]?.name;
  }
  const parent = node.parent;
  if (!(parent && isAssignment(mod, parent) && same(skipOuter(mod, parent.left), node)) && !patternSources(mod, node).length) return undefined;
  return calleeMember(mod, node)?.name ?? 'a member';
}

/** The member write `value` is the value of (`r.render = value`), for errors about what it puts there. */
export function writtenOnto(mod: ModuleAnalysis, value: Ast.Node): Ast.BinaryExpression | undefined {
  let node: Ast.Node = value;
  while (node.parent && isWrapper(mod, node.parent)) node = node.parent;
  const parent = node.parent;
  if (!parent || !isAssignment(mod, parent) || !same(parent.right, node)) return undefined;
  const left = skipOuter(mod, parent.left);
  return left.kind === mod.kind.PropertyAccessExpression || left.kind === mod.kind.ElementAccessExpression ? parent as Ast.BinaryExpression : undefined;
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
export function writtenMembers(mod: ModuleAnalysis, instance: Ast.NewExpression, name: string, depth: number, binding?: Ast.Node, own = false): PropertyValues {
  const k = mod.kind;
  const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
  // Any module may write one, also one this module does not reach through imports (see `Compiler.dependencyOf`).
  mod.typeDispatched = true;
  // (The checker is asked nothing where the project writes no such member: most calls on an instance.)
  const isWrite = (entry: Member) => entry.member.kind === k.PropertyAccessExpression || entry.member.kind === k.ElementAccessExpression ||
    (entry.member.kind === k.CallExpression && entry.builtin?.() !== false);
  const entries = [...mod.host.membersNamed(name), ...mod.host.membersNamed(PROTOTYPE), ...mod.host.membersNamed(ANY_MEMBER)].filter(isWrite);
  if (!entries.length) return none;
  const type = withoutNullish(mod, typeAt(mod, instance));
  if (isLoose(mod, type)) return none;
  const chain = classesOf(mod, skipOuter(mod, instance.expression));
  // Where each applies: the prototype of a class, a binding, or any value of a type.
  const scoped = entries.map((entry): { entry: Member; classes?: readonly Ast.ClassLikeDeclaration[]; declared?: Ast.Node; onPrototype?: boolean } => {
    const holder = skipOuter(mod, entry.holder);
    const access = calleeMember(mod, holder);
    // `View.prototype`: that class's. (`C.prototype` of a parameter or a loop's binding, `for (const C of [View, Other])`:
    // the prototype of any class of its type, below.)
    if (access?.name === 'prototype') {
      const classes = classesOf(mod, skipOuter(mod, access.receiver));
      if (classes.length) return { entry, classes, onPrototype: true };
      return { entry, onPrototype: true };
    }
    // A binding that holds an object made there (`const r = new Base()`): its writes are its own. An alias (`const s = r`)
    // or anything else may be any value of its type.
    const declared = holder.kind === k.Identifier ? declarationOf(mod, holder) : undefined;
    const made = declared?.kind === k.VariableDeclaration && (declared as Ast.VariableDeclaration).initializer &&
      skipOuter(mod, (declared as Ast.VariableDeclaration).initializer!);
    if (made && (made.kind === k.NewExpression || made.kind === k.ObjectLiteralExpression)) return { entry, declared };
    return { entry };
  });
  const typed = scoped.filter((scope) => !scope.classes && !scope.declared);
  const key = `${name}:${type.id}`;
  const byType = mod.host.writesByType.get(key, () => {
    const holders = typed.map(({ entry }) => withoutNullish(mod, typeAt(mod, skipOuter(mod, entry.holder))));
    const assignable = mod.host.batch(holders.map((holder) => mod.checker.isTypeAssignableTo.gen(holder, type)));
    // (A value whose type says nothing, `any`, is any value: not taken for one of this type; but a prototype of one,
    // `(C as any).prototype.render = f`, may be this class's: what it writes is unknown, see below.)
    return {
      values: typed.filter((_, index) => assignable[index] && !isLoose(mod, holders[index]!)).map(({ entry }) => entry.member),
      loose: typed.filter((scope, index) => scope.onPrototype && isLoose(mod, holders[index]!)).map(({ entry }) => entry.member),
    };
  });
  const out: PropertyValues = { ...none };
  for (const { entry, classes, declared, onPrototype } of scoped) {
    const loose = byType.loose.some((member) => same(member, entry.member));
    const applies = classes ? classes.length > 0 && chain.some((cls) => same(cls, classes[0]!))
      : declared ? !!binding && same(declared, binding)
      : loose || byType.values.some((member) => same(member, entry.member));
    if (!applies) continue;
    const named = entry.member.kind === k.CallExpression ? undefined : calleeMember(mod, entry.member)?.name;
    const prototype = named === PROTOTYPE || (entry.member.kind === k.CallExpression && calleeMember(mod, (entry.member as Ast.CallExpression).expression)?.name === 'setPrototypeOf');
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
    const held = prototypeHolds(mod, entry, name, depth);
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
function prototypeHolds(mod: ModuleAnalysis, entry: Member, name: string, depth: number): { values: Ast.Node[]; unknown?: Ast.Node } {
  const k = mod.kind;
  const proto = entry.value && skipOuter(mod, entry.value);
  if (!proto || proto.kind === k.NullKeyword) return { values: [] };
  const access = calleeMember(mod, proto);
  const held = access?.name === 'prototype' ? classMember(mod, classesOf(mod, skipOuter(mod, access.receiver)), name) : undefined;
  if (held === 'unknown') return { values: [], unknown: entry.member };
  if (held) return { values: Array.isArray(held) ? [...held] : [held as Ast.Node] };
  const found = propertyValues(mod, proto, name, depth + 1);
  return { values: [...found.values], unknown: found.unknown || found.params.length || !found.values.length ? entry.member : undefined };
}

/** The functions a member of the index holds: a method; what a field, property or assignment holds (`callbacksIn`); an accessor or parameter property is something unknown. */
export function memberFunctions(mod: ModuleAnalysis, entry: Member): Passed {
  const k = mod.kind;
  const node = entry.member;
  // A built-in's write whose value is not written out (`{ get() {...} }`): unknown.
  // (Nor a pattern's: `[registry.cell] = pair`.)
  if ((node.kind === k.CallExpression || node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) && !entry.value) return { fns: [], params: [], unknown: node };
  if (node.kind === k.MethodDeclaration) {
    const fn = implementationOf(mod, node as FnNode);
    // An abstract method, or an overload signature without an implementation, runs nothing of its own.
    return { fns: fn?.body ? [fn] : [], params: [] };
  }
  // A getter: what it returns. (One returning what a setter keeps, `this.#render`, returns a field: unknown.)
  if (node.kind === k.GetAccessor) {
    const returned = returnedExpressions(mod, node as Ast.GetAccessorDeclaration);
    if (!returned) return { fns: [], params: [], unknown: node };
    const found: Passed & { unknown?: Ast.Node } = { fns: [], params: [] };
    for (const value of returned) callbacksIn(mod, value, found);
    return { fns: [...found.fns], params: [...found.params], unknown: found.unknown };
  }
  if (node.kind === k.Parameter) return { fns: [], params: [], unknown: node };
  if (node.kind === k.SetAccessor || !entry.value) return { fns: [], params: [] };
  // A value that is no function (`count = 0`, a string): nothing to run.
  if (!mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, entry.value))).length) return { fns: [], params: [] };
  const found = callbacksIn(mod, entry.value);
  return { fns: [...found.fns], params: [...found.params], unknown: found.unknown };
}

