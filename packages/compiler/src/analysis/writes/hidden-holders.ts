/**
 * What code out of sight may hold of the project's objects: built-ins, hooks, constructors and iteration.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath, type CopyHooks, type LeafHooks } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { PassedArguments } from '../places/passed-arguments.ts';

export abstract class HiddenHolders extends PassedArguments {
  /** Getters and setters defined on objects of this module, by the object's declaration (see `definedAccessorsOf`). */
  private definedAccessors: Map<string, FnNode[] | 'unknown'> | undefined;

  /** What the built-in classifiers (builtins.ts) ask of this analysis, made once. */
  private builtinHooks: (CopyHooks & LeafHooks) | undefined;

  // What only this section calls in the rest of the analysis (the rest is in `AnalysisSurface`).
  /** The item types of a list, also one intersected with a function (a list field with optional arguments) or with more (`ColumnDef<TData>[] & [...TColumns]` of TanStack Table 9): those of each list in it (in `RowTypes`). */
  protected abstract listItemTypes(type: Sync.Type): Sync.Type[];
  /** Whether converting a value to a primitive may run the program's code (`valueOf`, `toString`, `Symbol.toPrimitive`, `toJSON` for `JSON.stringify`) (in `OpaqueCalls`). */
  protected abstract coercionRuns(expression: Ast.Node, depth?: number): boolean;
  /** Whether `await` of a value may run the program's code (in `OpaqueCalls`). */
  protected abstract awaitRuns(expression: Ast.Node): boolean;
  /** `awaitRuns` by type (in `OpaqueCalls`). */
  protected abstract awaitTypeRuns(awaited: Sync.Type): boolean;
  /** Whether a type's symbol is the library's (in `OpaqueCalls`). */
  protected abstract libraryType(symbol: Sync.Symbol): boolean;
  /** Whether a call of project functions (`bodies`, with `args`; undefined (in `OpaqueRuns`). */
  protected abstract followedOpaque(bodies: readonly FnNode[], args: readonly Ast.Node[] | undefined, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined, roots?: ReadonlySet<string> | 'any', handed?: Set<number>): boolean;

  /**
   * The getters and setters `Object.defineProperty`, `Object.defineProperties` or
   * `Reflect.defineProperty` put anywhere in this module on the object a name of this
   * module holds (`Object.defineProperty(o, 'b', { get() { ... } })`), which reading any
   * property of it may run; `unknown` when a descriptor is not written there or holds a
   * function the compiler does not find. Undefined when nothing defines one on it.
   */
  protected definedAccessorsOf(receiver: Ast.Node): FnNode[] | 'unknown' | undefined {
    const k = this.kind;
    const node = this.skipOuter(receiver);
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    if (!this.definedAccessors) {
      const all = new Map<string, FnNode[] | 'unknown'>();
      const add = (target: Ast.Node, found: FnNode[] | 'unknown') => {
        const name = this.skipOuter(target);
        const owner = name.kind === k.Identifier ? this.declarationOf(name) : undefined;
        if (!owner) return;
        const key = keyOf(owner);
        const known = all.get(key);
        all.set(key, known === 'unknown' || found === 'unknown' ? 'unknown' : [...(known ?? []), ...found]);
      };
      // The functions of a descriptor's `get` and `set`; `value` too, which a call of the property runs.
      const accessorsIn = (descriptor: Ast.Node | undefined): FnNode[] | 'unknown' => {
        const literal = descriptor && this.skipOuter(descriptor);
        if (!literal || literal.kind !== k.ObjectLiteralExpression) return 'unknown';
        const out: FnNode[] = [];
        for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.SpreadAssignment) return 'unknown';
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          if (name !== 'get' && name !== 'set' && name !== 'value') continue;
          if (property.kind === k.MethodDeclaration || property.kind === k.GetAccessor || property.kind === k.SetAccessor) {
            if (name !== 'value') out.push(property as FnNode);
            continue;
          }
          const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
          if (!value || !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).length) continue;
          if (name === 'value') continue;
          const fns = this.functionsOf(value);
          if (!fns.length) return 'unknown';
          out.push(...fns);
        }
        return out;
      };
      const visit = (child: Ast.Node): void => {
        if (child.kind === k.CallExpression) {
          const call = child as Ast.CallExpression;
          const member = this.calleeMember(call.expression);
          const owner = member && this.skipOuter(member.receiver);
          const builtin = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
          const [target, second, third] = call.arguments;
          if (target && member?.name === 'defineProperty' && (builtin === 'Object' || builtin === 'Reflect')) add(target, accessorsIn(third));
          else if (target && member?.name === 'defineProperties' && builtin === 'Object') {
            const descriptors = second && this.skipOuter(second);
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
      this.sourceFile.forEachChild(visit);
      this.definedAccessors = all;
    }
    return this.definedAccessors.get(keyOf(declaration));
  }

  /**
   * Whether a value handed to code out of sight holds a function that may run code out
   * of sight: one written there whose code does (`followedOpaque`), one the compiler
   * cannot find (a parameter, a property of state), a method of a project class it is an
   * instance of that does. Objects and lists written there are looked into; a value of a
   * type with function members from anywhere else may hold any.
   */
  protected holdsHidden(value: Ast.Node, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined, level: number): boolean {
    const k = this.kind;
    const node = this.skipOuter(value);
    if (level > 4) return this.typeHoldsFunction(this.withoutNullish(this.typeAt(node)), 0);
    if (this.isFunctionLiteral(node) || (this.isFnNode(node) && node.body)) return this.followedOpaque([node], undefined, owner, depth, pending);
    if (this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(node))).length) {
      const fns = this.functionsOf(node);
      return !fns.length || this.followedOpaque(fns, undefined, owner, depth, pending);
    }
    if (node.kind === k.ObjectLiteralExpression) {
      return (node as Ast.ObjectLiteralExpression).properties.some((property) => {
        if (property.kind === k.MethodDeclaration || property.kind === k.GetAccessor || property.kind === k.SetAccessor) {
          return this.followedOpaque([property as FnNode], undefined, owner, depth, pending);
        }
        const inner = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined;
        return !!inner && this.holdsHidden(inner, owner, depth, pending, level + 1);
      });
    }
    if (node.kind === k.ArrayLiteralExpression) {
      return (node as Ast.ArrayLiteralExpression).elements.some((element) =>
        this.holdsHidden(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, owner, depth, pending, level + 1));
    }
    if (node.kind === k.NewExpression) {
      const chain = this.classesOf(this.skipOuter((node as Ast.NewExpression).expression));
      // An instance of a library class: what made it was looked at where it was made.
      if (!chain.length) return false;
      const methods = chain.flatMap((cls) => (cls.members as readonly Ast.Node[]).filter((member) =>
        (member.kind === k.MethodDeclaration || member.kind === k.GetAccessor || member.kind === k.SetAccessor) && !!(member as FnNode).body) as FnNode[]);
      return this.followedOpaque(methods, undefined, owner, depth, pending);
    }
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      const initializer = declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (initializer && declaration!.getSourceFile().fileName === this.file) return this.holdsHidden(initializer, owner, depth, pending, level + 1);
    }
    return this.typeHoldsFunction(this.withoutNullish(this.typeAt(node)), 0);
  }

  /** Whether values of a type may hold a function: one with function-typed properties, or a list of such values. */
  private typeHoldsFunction(type: Sync.Type, level: number): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (level > 2) return false;
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return false;
    if (this.facts.callSignaturesOf(type).length) return true;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.typeHoldsFunction(member, level + 1));
    if (this.facts.isList(type)) return this.listItemTypes(type).some((argument) => this.typeHoldsFunction(argument, level + 1));
    if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection))) return false;
    // A type of the language (a `Date`, a `Map`) holds methods of its own, which run code of the language.
    const symbol = type.getSymbol();
    if (symbol && this.libraryType(symbol)) return false;
    const properties = this.facts.mayHold(this.checker.getPropertiesOfType(type));
    if (!properties.length) return false;
    const types = this.facts.typesOfSymbols(properties);
    return types.some((member) => !!member && this.facts.callSignaturesOf(this.withoutNullish(member)).length > 0);
  }

  /**
   * Whether the callee of a call declares, for its parameter `index` (any, for undefined),
   * a type that may hold functions it can call: an object type with function members, a
   * list of them, `any`, `unknown` or `object`. A type parameter (`push(...items: T[])`)
   * keeps what it is given.
   */
  protected takesHolderAt(call: Ast.CallExpression | Ast.NewExpression, index: number | undefined): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const declared = this.declaredSignatures(call);
    return declared.some((fn) => fn.parameters.some((parameter, position) => {
      const last = position === fn.parameters.length - 1;
      if (index !== undefined && position !== index && !(last && parameter.dotDotDotToken && index > position)) return false;
      let typeNode = parameter.type;
      if (!typeNode) return true;
      if (parameter.dotDotDotToken && typeNode.kind === k.ArrayType) typeNode = (typeNode as Ast.ArrayTypeNode).elementType;
      const type = this.withoutNullish(this.typeAt(typeNode));
      if (type.flags & TypeFlags.TypeParameter) return false;
      if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true;
      return this.typeHoldsFunction(type, 0);
    }));
  }

  /** The declarations of what a call runs that list its parameters: functions and methods, and a class's constructors for `new`. */
  private declaredSignatures(call: Ast.CallExpression | Ast.NewExpression): FnNode[] {
    const k = this.kind;
    return (this.calleeTarget(call.expression)?.symbol?.declarations ?? []).flatMap((handle) => {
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
  protected takesFunctionAt(call: Ast.CallExpression | Ast.NewExpression, index: number | undefined): boolean {
    const k = this.kind;
    const declared = this.declaredSignatures(call);
    if (declared.length) {
      return declared.some((fn) => fn.parameters.some((parameter, position) => {
        const last = position === fn.parameters.length - 1;
        if (index !== undefined && position !== index && !(last && parameter.dotDotDotToken && index > position)) return false;
        let type = parameter.type;
        if (!type) return true;
        if (parameter.dotDotDotToken && type.kind === k.ArrayType) type = (type as Ast.ArrayTypeNode).elementType;
        return this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(type))).length > 0;
      }));
    }
    const { SignatureKind } = this.host.backend.sync;
    const type = this.typeAt(call.expression);
    const members = type.flags & this.host.backend.sync.TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const signatures = members.flatMap((member) => this.checker.getSignaturesOfType(member, call.kind === this.kind.NewExpression ? SignatureKind.Construct : SignatureKind.Call));
    if (!signatures.length) return true;
    return signatures.some((signature) => {
      const count = signature.parameters.length;
      const at = index === undefined ? [...Array(count).keys()] : [Math.min(index, count - 1)];
      return at.some((position) => {
        if (position < 0) return false;
        let declared = this.facts.parameterType(signature, position);
        // `...items: T[]`: an element.
        if (index !== undefined && index >= count - 1 && this.facts.isList(declared)) declared = this.listItemTypes(declared)[0] ?? declared;
        return this.facts.callSignaturesOf(this.withoutNullish(declared)).length > 0;
      });
    });
  }
  protected get builtins(): CopyHooks & LeafHooks {
    return this.builtinHooks ??= {
      kind: this.kind,
      host: this.host,
      checker: this.checker,
      facts: this.facts,
      calleeTarget: (callee) => this.calleeTarget(callee),
      mayBeList: (node) => this.mayBeList(node),
      literalKey: (node) => this.literalKey(node),
      skipOuter: (node) => this.skipOuter(node),
      isFunctionLiteral: (node): node is Ast.ArrowFunction | Ast.FunctionExpression => this.isFunctionLiteral(node),
      typeAt: (node) => this.typeAt(node),
      listItemTypes: (type) => this.listItemTypes(type),
      awaitRuns: (expression) => this.awaitRuns(expression),
      awaitTypeRuns: (awaited) => this.awaitTypeRuns(awaited),
      iterationLeaves: (expression) => this.iterationLeaves(expression),
      coercionRuns: (expression) => this.coercionRuns(expression),
    };
  }

  /** What defining a class runs (see `windowCallsIn`): decorators, the `extends` expression, computed names, static initializers and blocks. */
  protected classDefinitionParts(node: Ast.ClassLikeDeclaration): Ast.Node[] {
    const k = this.kind;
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
  protected handsOn(value: Ast.Node, roots: ReadonlySet<string> | 'any', owner: FnNode | undefined, handed: Set<number> | undefined): boolean {
    const k = this.kind;
    for (const chain of this.referencesIn(value)) {
      if (!this.mayBeObject(this.typeAt(chain))) continue;
      const root = this.rootOf(chain);
      if (roots === 'any') {
        const param = owner && handed ? this.ownParamPath(root, owner) : undefined;
        if (!param) return true;
        handed!.add(param.index);
        continue;
      }
      const declaration = root.kind === k.Identifier ? this.declarationOf(root) : undefined;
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
  protected iterationLeaves(expression: Ast.Node): 'leaves' | 'opaque' {
    const { TypeFlags } = this.host.backend.sync;
    const iterated = this.skipOuter(expression);
    if (iterated.kind === this.kind.CallExpression || iterated.kind === this.kind.ArrayLiteralExpression) return 'leaves';
    const type = this.checker.getNonNullableType(this.typeAt(iterated));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const plain = (member: Sync.Type) => !!(member.flags & TypeFlags.StringLike) || this.facts.isList(member) ||
      ['Map', 'Set', 'ReadonlyMap', 'ReadonlySet'].includes(member.getSymbol()?.name ?? '');
    return members.every(plain) ? 'leaves' : 'opaque';
  }

  /**
   * What reading or writing a property a project getter or setter handles runs: the
   * getter, or the setter with the value assigned (see `followedOpaque`).
   */
  protected accessorLeaves(
    access: Ast.PropertyAccessExpression, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
    roots: ReadonlySet<string> | 'any' = 'any', handed?: Set<number>,
  ): 'leaves' | 'opaque' {
    const k = this.kind;
    const parent = access.parent;
    const assigned = parent && this.isAssignment(parent) && same(parent.left, access) ? parent : undefined;
    const kinds = assigned ? (assigned.operatorToken.kind === k.EqualsToken ? [k.SetAccessor] : [k.GetAccessor, k.SetAccessor]) : [k.GetAccessor];
    const bodies = (this.symbolAt(access.name)?.declarations ?? [])
      .filter((handle) => kinds.includes(handle.kind) && !isExternalPath(handle.path))
      .flatMap((handle) => {
        const accessor = handle.resolve() as FnNode | undefined;
        return accessor?.body ? [accessor] : [];
      });
    const defined = this.definedAccessorsOf(access.expression);
    if (defined === 'unknown') return 'opaque';
    if (defined) bodies.push(...defined);
    return this.followedOpaque(bodies, assigned ? [assigned.right] : [], owner, depth, pending, roots, handed) ? 'opaque' : 'leaves';
  }
}
