/**
 * What code out of sight may hold of the project's objects: built-ins, hooks, constructors and iteration.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath, type CopyHooks, type LeafHooks } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isFnNode, isFunctionLiteral, literalKey, skipOuter } from '../syntax-helpers.ts';
import { declarationOf, rootOf, symbolAt, typeAt } from '../checker-access.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { functionsOf, mayBeList, referencesIn } from '../fragment-arguments.ts';
import { followedOpaque } from './opaque-runs.ts';
import { classesOf } from '../places/called-classes.ts';
import { isAssignment, isConstName } from '../bindings/assignments.ts';
import { listItemTypes } from '../packages/row-types.ts';
import { awaitRuns, awaitTypeRuns, coercionRuns, libraryType } from './opaque-calls.ts';
import { calleeTarget } from '../returns/settled-bindings.ts';
import { mayBeObject } from '../places/defaults.ts';
import { ownParamPath } from '../callbacks/parameter-paths.ts';

/**
 * The getters and setters `Object.defineProperty`, `Object.defineProperties` or
 * `Reflect.defineProperty` put anywhere in this module on the object a name of this
 * module holds (`Object.defineProperty(o, 'b', { get() { ... } })`), which reading any
 * property of it may run; `unknown` when a descriptor is not written there or holds a
 * function the compiler does not find. Undefined when nothing defines one on it.
 */
export function definedAccessorsOf(mod: ModuleAnalysis, receiver: Ast.Node): FnNode[] | 'unknown' | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, receiver);
  if (node.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  if (!declaration || declaration.getSourceFile().fileName !== mod.file) return undefined;
  if (!mod.definedAccessors) {
    const all = new Map<string, FnNode[] | 'unknown'>();
    const add = (target: Ast.Node, found: FnNode[] | 'unknown') => {
      const name = skipOuter(mod, target);
      const owner = name.kind === k.Identifier ? declarationOf(mod, name) : undefined;
      if (!owner) return;
      const key = keyOf(owner);
      const known = all.get(key);
      all.set(key, known === 'unknown' || found === 'unknown' ? 'unknown' : [...(known ?? []), ...found]);
    };
    // The functions of a descriptor's `get` and `set`; `value` too, which a call of the property runs.
    const accessorsIn = (descriptor: Ast.Node | undefined): FnNode[] | 'unknown' => {
      const literal = descriptor && skipOuter(mod, descriptor);
      if (!literal || literal.kind !== k.ObjectLiteralExpression) return 'unknown';
      const out: FnNode[] = [];
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) return 'unknown';
        const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
        if (name !== 'get' && name !== 'set' && name !== 'value') continue;
        if (property.kind === k.MethodDeclaration || property.kind === k.GetAccessor || property.kind === k.SetAccessor) {
          if (name !== 'value') out.push(property as FnNode);
          continue;
        }
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
        if (!value || !mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, value))).length) continue;
        if (name === 'value') continue;
        const fns = functionsOf(mod, value);
        if (!fns.length) return 'unknown';
        out.push(...fns);
      }
      return out;
    };
    const visit = (child: Ast.Node): void => {
      if (child.kind === k.CallExpression) {
        const call = child as Ast.CallExpression;
        const member = calleeMember(mod, call.expression);
        const owner = member && skipOuter(mod, member.receiver);
        const builtin = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
        const [target, second, third] = call.arguments;
        if (target && member?.name === 'defineProperty' && (builtin === 'Object' || builtin === 'Reflect')) add(target, accessorsIn(third));
        else if (target && member?.name === 'defineProperties' && builtin === 'Object') {
          const descriptors = second && skipOuter(mod, second);
          if (descriptors?.kind !== k.ObjectLiteralExpression) add(target, 'unknown');
          else {
            for (const property of (descriptors as Ast.ObjectLiteralExpression).properties) {
              add(target, property.kind === k.PropertyAssignment ? accessorsIn((property as Ast.PropertyAssignment).initializer) : 'unknown');
            }
          }
        }
      }
      child.forEachChild(visit);
    };
    mod.sourceFile.forEachChild(visit);
    mod.definedAccessors = all;
  }
  return mod.definedAccessors.get(keyOf(declaration));
}

/**
 * Whether a value handed to code out of sight holds a function that may run code out
 * of sight: one written there whose code does (`followedOpaque`), one the compiler
 * cannot find (a parameter, a property of state), a method of a project class it is an
 * instance of that does. Objects and lists written there are looked into; a value of a
 * type with function members from anywhere else may hold any.
 */
export function holdsHidden(mod: ModuleAnalysis, value: Ast.Node, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined, level: number): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, value);
  if (level > 4) return typeHoldsFunction(mod, withoutNullish(mod, typeAt(mod, node)), 0);
  if (isFunctionLiteral(mod, node) || (isFnNode(mod, node) && node.body)) return followedOpaque(mod, [node], undefined, owner, depth, pending);
  if (mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, node))).length) {
    const fns = functionsOf(mod, node);
    return !fns.length || followedOpaque(mod, fns, undefined, owner, depth, pending);
  }
  if (node.kind === k.ObjectLiteralExpression) {
    return (node as Ast.ObjectLiteralExpression).properties.some((property) => {
      if (property.kind === k.MethodDeclaration || property.kind === k.GetAccessor || property.kind === k.SetAccessor) {
        return followedOpaque(mod, [property as FnNode], undefined, owner, depth, pending);
      }
      const inner = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
        : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined;
      return !!inner && holdsHidden(mod, inner, owner, depth, pending, level + 1);
    });
  }
  if (node.kind === k.ArrayLiteralExpression) {
    return (node as Ast.ArrayLiteralExpression).elements.some((element) =>
      holdsHidden(mod, element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, owner, depth, pending, level + 1));
  }
  if (node.kind === k.NewExpression) {
    const chain = classesOf(mod, skipOuter(mod, (node as Ast.NewExpression).expression));
    // An instance of a library class: what made it was looked at where it was made.
    if (!chain.length) return false;
    const methods = chain.flatMap((cls) => (cls.members as readonly Ast.Node[]).filter((member) =>
      (member.kind === k.MethodDeclaration || member.kind === k.GetAccessor || member.kind === k.SetAccessor) && !!(member as FnNode).body) as FnNode[]);
    return followedOpaque(mod, methods, undefined, owner, depth, pending);
  }
  if (node.kind === k.Identifier) {
    const declaration = declarationOf(mod, node);
    const initializer = declaration?.kind === k.VariableDeclaration && isConstName(mod, (declaration as Ast.VariableDeclaration).name)
      ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    if (initializer && declaration!.getSourceFile().fileName === mod.file) return holdsHidden(mod, initializer, owner, depth, pending, level + 1);
  }
  return typeHoldsFunction(mod, withoutNullish(mod, typeAt(mod, node)), 0);
}

/** Whether values of a type may hold a function: one with function-typed properties, or a list of such values. */
function typeHoldsFunction(mod: ModuleAnalysis, type: Sync.Type, level: number): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  if (level > 2) return false;
  if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return false;
  if (mod.facts.callSignaturesOf(type).length) return true;
  if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => typeHoldsFunction(mod, member, level + 1));
  if (mod.facts.isList(type)) return listItemTypes(mod, type).some((argument) => typeHoldsFunction(mod, argument, level + 1));
  if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection))) return false;
  // A type of the language (a `Date`, a `Map`) holds methods of its own, which run code of the language.
  const symbol = type.getSymbol();
  if (symbol && libraryType(mod, symbol)) return false;
  const properties = mod.facts.mayHold(mod.checker.getPropertiesOfType(type));
  if (!properties.length) return false;
  const types = mod.facts.typesOfSymbols(properties);
  return types.some((member) => !!member && mod.facts.callSignaturesOf(withoutNullish(mod, member)).length > 0);
}

/**
 * Whether the callee of a call declares, for its parameter `index` (any, for undefined),
 * a type that may hold functions it can call: an object type with function members, a
 * list of them, `any`, `unknown` or `object`. A type parameter (`push(...items: T[])`)
 * keeps what it is given.
 */
export function takesHolderAt(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression, index: number | undefined): boolean {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  const declared = declaredSignatures(mod, call);
  return declared.some((fn) => fn.parameters.some((parameter, position) => {
    const last = position === fn.parameters.length - 1;
    if (index !== undefined && position !== index && !(last && parameter.dotDotDotToken && index > position)) return false;
    let typeNode = parameter.type;
    if (!typeNode) return true;
    if (parameter.dotDotDotToken && typeNode.kind === k.ArrayType) typeNode = (typeNode as Ast.ArrayTypeNode).elementType;
    const type = withoutNullish(mod, typeAt(mod, typeNode));
    if (type.flags & TypeFlags.TypeParameter) return false;
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true;
    return typeHoldsFunction(mod, type, 0);
  }));
}

/** The declarations of what a call runs that list its parameters: functions and methods, and a class's constructors for `new`. */
function declaredSignatures(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression): FnNode[] {
  const k = mod.kind;
  return (calleeTarget(mod, call.expression)?.symbol?.declarations ?? []).flatMap((handle) => {
    const node = handle.resolve();
    if (!node) return [];
    if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) {
      return ((node as Ast.ClassLikeDeclaration).members as readonly Ast.Node[]).filter((member) => member.kind === k.Constructor) as FnNode[];
    }
    return Array.isArray((node as FnNode).parameters) ? [node as FnNode] : [];
  });
}

/**
 * Whether the callee of a call declares a function for its parameter `index` (any
 * parameter, for undefined): a callback it may call. As declared, before the call's
 * type arguments: `push(...items: T[])` takes values, whatever they are.
 */
export function takesFunctionAt(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression, index: number | undefined): boolean {
  const k = mod.kind;
  const declared = declaredSignatures(mod, call);
  if (declared.length) {
    return declared.some((fn) => fn.parameters.some((parameter, position) => {
      const last = position === fn.parameters.length - 1;
      if (index !== undefined && position !== index && !(last && parameter.dotDotDotToken && index > position)) return false;
      let type = parameter.type;
      if (!type) return true;
      if (parameter.dotDotDotToken && type.kind === k.ArrayType) type = (type as Ast.ArrayTypeNode).elementType;
      return mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, type))).length > 0;
    }));
  }
  const { SignatureKind } = mod.host.backend.sync;
  const type = typeAt(mod, call.expression);
  const members = type.flags & mod.host.backend.sync.TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  const signatures = members.flatMap((member) => mod.checker.getSignaturesOfType(member, call.kind === mod.kind.NewExpression ? SignatureKind.Construct : SignatureKind.Call));
  if (!signatures.length) return true;
  return signatures.some((signature) => {
    const count = signature.parameters.length;
    const at = index === undefined ? [...Array(count).keys()] : [Math.min(index, count - 1)];
    return at.some((position) => {
      if (position < 0) return false;
      let declared = mod.facts.parameterType(signature, position);
      // `...items: T[]`: an element.
      if (index !== undefined && index >= count - 1 && mod.facts.isList(declared)) declared = listItemTypes(mod, declared)[0] ?? declared;
      return mod.facts.callSignaturesOf(withoutNullish(mod, declared)).length > 0;
    });
  });
}
export function builtins(mod: ModuleAnalysis): CopyHooks & LeafHooks {
  return mod.builtinHooks ??= {
    kind: mod.kind,
    host: mod.host,
    checker: mod.checker,
    facts: mod.facts,
    calleeTarget: (callee) => calleeTarget(mod, callee),
    mayBeList: (node) => mayBeList(mod, node),
    literalKey: (node) => literalKey(mod, node),
    skipOuter: (node) => skipOuter(mod, node),
    isFunctionLiteral: (node): node is Ast.ArrowFunction | Ast.FunctionExpression => isFunctionLiteral(mod, node),
    typeAt: (node) => typeAt(mod, node),
    listItemTypes: (type) => listItemTypes(mod, type),
    awaitRuns: (expression) => awaitRuns(mod, expression),
    awaitTypeRuns: (awaited) => awaitTypeRuns(mod, awaited),
    iterationLeaves: (expression) => iterationLeaves(mod, expression),
    coercionRuns: (expression) => coercionRuns(mod, expression),
  };
}

/** What defining a class runs (see `windowCallsIn`): decorators, the `extends` expression, computed names, static initializers and blocks. */
export function classDefinitionParts(mod: ModuleAnalysis, node: Ast.ClassLikeDeclaration): Ast.Node[] {
  const k = mod.kind;
  const out: Ast.Node[] = [];
  const decorators = (member: Ast.Node) => ((member as { modifiers?: readonly Ast.Node[] }).modifiers ?? []).filter((modifier) => modifier.kind === k.Decorator);
  out.push(...decorators(node));
  for (const clause of node.heritageClauses ?? []) {
    if (clause.token === k.ExtendsKeyword) out.push(...clause.types.map((type) => (type as Ast.ExpressionWithTypeArguments).expression));
  }
  for (const member of node.members) {
    out.push(...decorators(member));
    const name = (member as Ast.PropertyDeclaration).name;
    if (name?.kind === k.ComputedPropertyName) out.push((name as Ast.ComputedPropertyName).expression);
    const isStatic = !!(member as Ast.PropertyDeclaration).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword);
    if (member.kind === k.PropertyDeclaration && isStatic && (member as Ast.PropertyDeclaration).initializer) out.push((member as Ast.PropertyDeclaration).initializer!);
    if (member.kind === k.ClassStaticBlockDeclaration) out.push((member as Ast.ClassStaticBlockDeclaration).body);
  }
  return out;
}

/**
 * Whether handing `value` to code that may change it may change what a guard reads:
 * it is, or holds, an object of `roots` (a declaration's key). For `any` (a function
 * followed for its callers, see `runsOpaque`), any object, except one under a parameter
 * of `owner`, which is recorded in `handed` for each caller to check against what it
 * passes there: the same rule at the call site and inside what it calls.
 */
export function handsOn(mod: ModuleAnalysis, value: Ast.Node, roots: ReadonlySet<string> | 'any', owner: FnNode | undefined, handed: Set<number> | undefined): boolean {
  const k = mod.kind;
  for (const chain of referencesIn(mod, value)) {
    if (!mayBeObject(mod, typeAt(mod, chain))) continue;
    const root = rootOf(mod, chain);
    if (roots === 'any') {
      const param = owner && handed ? ownParamPath(mod, root, owner) : undefined;
      if (!param) return true;
      handed!.add(param.index);
      continue;
    }
    const declaration = root.kind === k.Identifier ? declarationOf(mod, root) : undefined;
    if (declaration && roots.has(keyOf(declaration))) return true;
  }
  return false;
}

/**
 * What a `for...of` or a spread runs as it iterates: nothing out of sight over a list,
 * a string, a `Map` or a `Set`, or what a call there returns (the call is judged itself,
 * and a generator it makes runs its body there); else an iterator made elsewhere, which
 * may run anything (a generator's body).
 */
export function iterationLeaves(mod: ModuleAnalysis, expression: Ast.Node): 'leaves' | 'opaque' {
  const { TypeFlags } = mod.host.backend.sync;
  const iterated = skipOuter(mod, expression);
  if (iterated.kind === mod.kind.CallExpression || iterated.kind === mod.kind.ArrayLiteralExpression) return 'leaves';
  const type = mod.checker.getNonNullableType(typeAt(mod, iterated));
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  const plain = (member: Sync.Type) => !!(member.flags & TypeFlags.StringLike) || mod.facts.isList(member) ||
    ['Map', 'Set', 'ReadonlyMap', 'ReadonlySet'].includes(member.getSymbol()?.name ?? '');
  return members.every(plain) ? 'leaves' : 'opaque';
}

/**
 * What reading or writing a property a project getter or setter handles runs: the
 * getter, or the setter with the value assigned (see `followedOpaque`).
 */
export function accessorLeaves(mod: ModuleAnalysis, 
  access: Ast.PropertyAccessExpression, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
  roots: ReadonlySet<string> | 'any' = 'any', handed?: Set<number>,
): 'leaves' | 'opaque' {
  const k = mod.kind;
  const parent = access.parent;
  const assigned = parent && isAssignment(mod, parent) && same(parent.left, access) ? parent : undefined;
  const kinds = assigned ? (assigned.operatorToken.kind === k.EqualsToken ? [k.SetAccessor] : [k.GetAccessor, k.SetAccessor]) : [k.GetAccessor];
  const bodies = (symbolAt(mod, access.name)?.declarations ?? [])
    .filter((handle) => kinds.includes(handle.kind) && !isExternalPath(handle.path))
    .flatMap((handle) => {
      const accessor = handle.resolve() as FnNode | undefined;
      return accessor?.body ? [accessor] : [];
    });
  const defined = definedAccessorsOf(mod, access.expression);
  if (defined === 'unknown') return 'opaque';
  if (defined) bodies.push(...defined);
  return followedOpaque(mod, bodies, assigned ? [assigned.right] : [], owner, depth, pending, roots, handed) ? 'opaque' : 'leaves';
}

