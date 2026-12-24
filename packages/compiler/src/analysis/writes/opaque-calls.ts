/**
 * Calls between the start and the read whose code is out of sight, and conversions that run code (`toString`,
 * `valueOf`, getters, `await`).
 */
import type { FieldSite, FnNode, OperationMeta, StaleWrite, WindowCall } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { LATER_BUILTINS, LATER_HOOKS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { builtinLeaves, COERCION_METHODS, isExternalPath } from '../builtins.ts';
import { ANY_NAMES } from '../field-writes.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { WriteWindow } from './write-window.ts';

export abstract class OpaqueCalls extends WriteWindow {
  /** The calls a function makes while it runs, by function (see `callsIn`). */
  private windowCalls = new Map<string, readonly { call: WindowCall; site: Ast.Node }[]>();
  private coercing: Set<number> | undefined;
  /** The project classes `super(...)` in a constructor runs (in `OpaqueRuns`). */
  protected abstract baseClassesOf(call: WindowCall): Ast.ClassLikeDeclaration[];
  /** Whether making an instance of project classes (a class and those it extends) may run code the compiler cannot see (in `OpaqueRuns`). */
  protected abstract constructedOpaque(classes: readonly Ast.ClassLikeDeclaration[], args: readonly Ast.Node[], owner: FnNode | undefined, depth: number, pending: Set<string> | undefined, roots?: ReadonlySet<string> | 'any', handed?: Set<number>): boolean;

  /**
   * A call in the window of a guard that the compiler cannot prove leaves what the guard
   * reads alone, which widens it: one of a function it cannot see (a bound function, a
   * function held in a prop or made by another call), unless every object the guard reads
   * is a local that never escaped; or one of a library that is handed one of them. Calls
   * of the project's functions are followed (their writes are sites); those of the
   * language's built-ins, of hooks, and of the generated module are known.
   */
  protected opaqueCall(reference: Ast.Node, meta: OperationMeta, roots: ReadonlySet<string>, once: boolean): StaleWrite | undefined {
    const boundary = meta.boundary;
    if (!boundary) return undefined;
    const calls = this.windowCallsIn(boundary);
    if (!calls.length) return undefined;
    let local: boolean | undefined;
    for (const { call, site } of calls) {
      if (call.pos < meta.callStart || within(call, meta.call)) continue;
      const pseudo: FieldSite = { names: ANY_NAMES, at: call, site };
      if (!this.inWindow(pseudo, reference, meta, once, 'guard')) continue;
      const verdict = this.callLeaves(call, roots);
      if (verdict === 'leaves') continue;
      if (verdict === 'opaque') {
        // Every object on the way to the value read, not only the first (`local.settings.on`).
        local ??= (() => {
          const { root, steps } = this.chainOf(reference);
          const first = root.kind === this.kind.Identifier ? this.declarationOf(root) : undefined;
          return [...roots].every((key) => {
            const declaration = this.rootDeclarations.get(key);
            return this.neverEscaped(declaration, boundary, first && same(first, declaration!) ? steps : []);
          });
        })();
        if (local) continue;
      }
      return { reference, site: pseudo, name: '*' };
    }
    return undefined;
  }

  /**
   * The calls `fn` makes while it runs (see `WindowCall`), with where each runs: in it, or
   * in a callback a call there runs right away (see `opaqueCall`).
   */
  protected windowCallsIn(fn: Ast.Node): readonly { call: WindowCall; site: Ast.Node }[] {
    const key = keyOf(fn);
    const known = this.windowCalls.get(key);
    if (known) return known;
    const k = this.kind;
    const out: { call: WindowCall; site: Ast.Node }[] = [];
    const accesses: { call: WindowCall; site: Ast.Node }[] = [];
    const visit = (node: Ast.Node, site: Ast.Node | undefined) => {
      if (!same(node, fn)) {
        if (this.isFunctionBoundary(node)) {
          const now = this.runsNow(node) ?? this.runByHidden(node);
          if (!now || now === 'never') return;
          node.forEachChild((child) => visit(child, site ?? now));
          return;
        }
        if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) {
          // Defining a class runs its decorators, its `extends` expression, computed member
          // names, static initializers and static blocks; its methods run on its instances.
          for (const part of this.classDefinitionParts(node as Ast.ClassLikeDeclaration)) visit(part, site);
          return;
        }
      }
      if (node.kind === k.CallExpression || node.kind === k.NewExpression || node.kind === k.TaggedTemplateExpression || node.kind === k.ForOfStatement ||
          node.kind === k.SpreadElement || this.implicitRun(node)) {
        out.push({ call: node as WindowCall, site: site ?? node });
      } else if (node.kind === k.PropertyAccessExpression) {
        accesses.push({ call: node as Ast.PropertyAccessExpression, site: site ?? node });
      }
      node.forEachChild((child) => visit(child, site));
    };
    visit(fn, undefined);
    // A getter or setter of the project runs where its property is read or written.
    this.prefetchSymbols(accesses.map(({ call }) => (call as Ast.PropertyAccessExpression).name));
    const { SymbolFlags } = this.host.backend.sync;
    for (const access of accesses) {
      const symbol = this.symbolAt((access.call as Ast.PropertyAccessExpression).name);
      if (symbol && symbol.flags & SymbolFlags.Accessor && symbol.declarations.some((handle) => !isExternalPath(handle.path))) out.push(access);
      // A getter or setter `Object.defineProperty` put on the object (`definedAccessors`).
      else if (this.definedAccessorsOf((access.call as Ast.PropertyAccessExpression).expression)) out.push(access);
    }
    out.sort((a, b) => a.call.pos - b.call.pos);
    this.windowCalls.set(key, out);
    return out;
  }

  /**
   * What a call does to the objects of `roots`: `leaves` them alone (a function the
   * compiler follows and that calls nothing out of sight, see `followedOpaque`, a
   * built-in of the language, a hook, the generated module, a library function not
   * handed one), `touches` them (a library function handed one), or is `opaque` (a
   * function it cannot see, which may hold any of them). `any` for roots the caller does
   * not know (see `runsOpaque`): a library function handed any object touches.
   */
  protected callLeaves(
    call: WindowCall,
    roots: ReadonlySet<string> | 'any',
    owner?: FnNode,
    depth = 0,
    pending?: Set<string>,
    handed?: Set<number>,
  ): 'leaves' | 'touches' | 'opaque' {
    const k = this.kind;
    if (this.implicitRun(call)) return this.implicitLeaves(call, owner, depth, pending);
    if (call.kind === k.ForOfStatement) return this.iterationLeaves((call as Ast.ForOfStatement).expression);
    if (call.kind === k.SpreadElement) return this.iterationLeaves((call as Ast.SpreadElement).expression);
    if (call.kind === k.PropertyAccessExpression) return this.accessorLeaves(call as Ast.PropertyAccessExpression, owner, depth, pending, roots, handed);
    if (call.kind === k.CallExpression && this.generatedEntry(call as Ast.CallExpression)) return 'leaves';
    // `count.peek()` reads the signal, as `count.value` does: it writes nothing.
    if (call.kind === k.CallExpression && this.signalRead(call as Ast.CallExpression)) return 'leaves';
    // A tagged template calls its tag with the strings and the values.
    const tagged = call.kind === k.TaggedTemplateExpression ? call as Ast.TaggedTemplateExpression : undefined;
    const callee = tagged ? tagged.tag : (call as Ast.CallExpression).expression;
    const args: readonly Ast.Node[] = tagged
      ? tagged.template.kind === k.TemplateExpression ? (tagged.template as Ast.TemplateExpression).templateSpans.map((span) => span.expression) : []
      : (call as Ast.CallExpression).arguments ?? [];
    const target = this.calleeTarget(callee);
    const handles = target?.symbol?.declarations ?? [];
    if (handles.some((handle) => handle.path === this.host.generatedPath)) return 'leaves';
    // `super(...)` and `new C(...)` of project classes: their constructors and field initializers run.
    const made = call.kind === k.NewExpression ? this.classesOf(this.skipOuter(callee))
      : this.skipOuter(callee).kind === k.SuperKeyword ? this.baseClassesOf(call) : undefined;
    if (made?.length) return this.constructedOpaque(made, args, owner, depth, pending, roots, handed) ? 'opaque' : 'leaves';
    const invoked = tagged ? undefined : this.invokedBy(call as Ast.CallExpression);
    const bodies = tagged ? this.functionsOf(callee) : invoked ? this.functionsOf(invoked.fn) : this.calleeBodies(call as Ast.CallExpression);
    // The tag gets the strings first: what it calls of its arguments is not known.
    if (bodies.length) return this.followedOpaque(bodies, tagged ? undefined : invoked ? invoked.args : args, owner, depth, pending, roots, handed) ? 'opaque' : 'leaves';
    // `f.call(self, ...)` of a function out of sight: as a call of it.
    const handled = invoked ? this.calleeTarget(invoked.fn)?.symbol?.declarations ?? [] : handles;
    if (!this.outOfSight(handled)) return 'opaque';
    // Code out of sight runs what it is handed: a function whose code is out of sight too, or one of the project's that runs such code.
    const later = LATER_BUILTINS.has(target?.text ?? '') || LATER_HOOKS.has(target?.text ?? '');
    if (!invoked && !later && this.handsHidden(call as Ast.CallExpression | Ast.NewExpression, args, owner, depth, pending)) return 'opaque';
    // `run.call(list, f)` with `const run = [].forEach`: what it is handed, whatever it calls.
    if (invoked && (invoked.args ?? args).some((arg) => {
      const value = this.skipOuter(arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg);
      return !this.isFunctionLiteral(value) && this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).length > 0 &&
        (!this.functionsOf(value).length || this.followedOpaque(this.functionsOf(value), undefined, owner, depth, pending));
    })) return 'opaque';
    if (this.libraryDeclarations(handled)) return builtinLeaves(callee, args, this.builtins);
    if (invoked) return 'opaque';
    if (/^use[A-Z]/.test(target!.symbol!.name)) return 'leaves';
    // A library function sees what it is given: an object of `roots`, or something holding one.
    const given = [...args, ...(target?.receiver ? [target.receiver] : [])];
    return given.some((value) => this.handsOn(value, roots, owner, handed)) ? 'touches' : 'leaves';
  }

  /**
   * Code the language runs at a node without a call written there, which may be the
   * program's: a coercion of an operand to a primitive (`+v`, `v + ''`, `v < 1`, `v == 1`,
   * `${v}`, `o[v]`, `v++`, which run `valueOf`, `toString` or `Symbol.toPrimitive`), `await`
   * (a thenable's `then`), `instanceof` (`Symbol.hasInstance`), array destructuring and
   * `yield*` (an iterator), a decorator, and a `using` declaration (`Symbol.dispose`).
   * Judged by `implicitLeaves`.
   */
  private implicitRun(node: Ast.Node): boolean {
    const k = this.kind;
    switch (node.kind) {
      case k.PrefixUnaryExpression: {
        const operator = (node as Ast.PrefixUnaryExpression).operator;
        return operator === k.PlusToken || operator === k.MinusToken || operator === k.TildeToken || operator === k.PlusPlusToken || operator === k.MinusMinusToken;
      }
      case k.PostfixUnaryExpression:
      case k.AwaitExpression:
      case k.Decorator:
        return true;
      case k.BinaryExpression:
        return this.coercingOperators().has((node as Ast.BinaryExpression).operatorToken.kind) || (node as Ast.BinaryExpression).operatorToken.kind === k.InstanceOfKeyword ||
          (node as Ast.BinaryExpression).operatorToken.kind === k.InKeyword ||
          // `[a] = it`: a destructuring assignment iterates.
          ((node as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken && this.skipOuter((node as Ast.BinaryExpression).left).kind === k.ArrayLiteralExpression);
      case k.TemplateExpression:
        return node.parent?.kind !== k.TaggedTemplateExpression;
      case k.ElementAccessExpression:
        return this.literalKey((node as Ast.ElementAccessExpression).argumentExpression) === undefined;
      case k.YieldExpression:
        return !!(node as Ast.YieldExpression).asteriskToken;
      case k.VariableDeclaration: {
        const variable = node as Ast.VariableDeclaration;
        const using = !!node.parent && !!(node.parent.flags & this.host.backend.ast.NodeFlags.Using);
        return using || (variable.name.kind === k.ArrayBindingPattern && !!variable.initializer);
      }
      default:
        return false;
    }
  }

  /** Operators that convert their operands to primitives, which may run `valueOf` or `toString` of an object. */
  private coercingOperators(): ReadonlySet<number> {
    if (this.coercing) return this.coercing;
    const k = this.kind;
    return (this.coercing = new Set<number>([
      k.PlusToken, k.MinusToken, k.AsteriskToken, k.SlashToken, k.PercentToken, k.AsteriskAsteriskToken,
      k.AmpersandToken, k.BarToken, k.CaretToken, k.LessThanLessThanToken, k.GreaterThanGreaterThanToken, k.GreaterThanGreaterThanGreaterThanToken,
      k.LessThanToken, k.GreaterThanToken, k.LessThanEqualsToken, k.GreaterThanEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken,
      k.PlusEqualsToken, k.MinusEqualsToken, k.AsteriskEqualsToken, k.SlashEqualsToken, k.PercentEqualsToken, k.AsteriskAsteriskEqualsToken,
      k.AmpersandEqualsToken, k.BarEqualsToken, k.CaretEqualsToken, k.LessThanLessThanEqualsToken, k.GreaterThanGreaterThanEqualsToken,
      k.GreaterThanGreaterThanGreaterThanEqualsToken,
    ]));
  }

  /** What code `implicitRun` names runs: the language's own (`leaves`), or code that may be the program's (`opaque`). */
  private implicitLeaves(node: Ast.Node, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined): 'leaves' | 'opaque' {
    const k = this.kind;
    const verdict = (runs: boolean) => (runs ? 'opaque' : 'leaves');
    switch (node.kind) {
      case k.PrefixUnaryExpression:
        return verdict(this.coercionRuns((node as Ast.PrefixUnaryExpression).operand));
      case k.PostfixUnaryExpression:
        return verdict(this.coercionRuns((node as Ast.PostfixUnaryExpression).operand));
      case k.TemplateExpression:
        return verdict((node as Ast.TemplateExpression).templateSpans.some((span) => this.coercionRuns(span.expression)));
      case k.ElementAccessExpression:
        return verdict(this.coercionRuns((node as Ast.ElementAccessExpression).argumentExpression));
      case k.YieldExpression:
        return (node as Ast.YieldExpression).expression ? this.iterationLeaves((node as Ast.YieldExpression).expression!) : 'leaves';
      case k.AwaitExpression:
        return verdict(this.awaitRuns((node as Ast.AwaitExpression).expression));
      case k.Decorator: {
        // `@dec` calls `dec` with the class; `@dec(x)` is a call of its own, and calls what it returns.
        const expression = this.skipOuter((node as Ast.Decorator).expression);
        const bodies = expression.kind === k.CallExpression ? [] : this.functionsOf(expression);
        return bodies.length && !this.followedOpaque(bodies, undefined, owner, depth, pending) ? 'leaves' : 'opaque';
      }
      case k.VariableDeclaration: {
        const variable = node as Ast.VariableDeclaration;
        // Disposal runs `Symbol.dispose` of what it holds when the block is left.
        if (node.parent && node.parent.flags & this.host.backend.ast.NodeFlags.Using) return 'opaque';
        return this.iterationLeaves(variable.initializer!);
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator === k.EqualsToken) return this.iterationLeaves(binary.right);
        if (operator === k.InstanceOfKeyword) return verdict(this.hasInstanceRuns(binary.right));
        if (operator === k.InKeyword) return verdict(this.coercionRuns(binary.left));
        if (operator === k.EqualsEqualsToken || operator === k.ExclamationEqualsToken) {
          // Against `null` or `undefined`, nothing is converted.
          const nullish = (side: Ast.Node) => {
            const value = this.skipOuter(side);
            return value.kind === k.NullKeyword || (value.kind === k.Identifier && (value as Ast.Identifier).text === 'undefined');
          };
          if (nullish(binary.left) || nullish(binary.right)) return 'leaves';
        }
        return verdict(this.coercionRuns(binary.left) || this.coercionRuns(binary.right));
      }
      default:
        return 'opaque';
    }
  }

  /**
   * Whether converting a value to a primitive may run the program's code (`valueOf`,
   * `toString`, `Symbol.toPrimitive`, `toJSON` for `JSON.stringify`): not for a primitive
   * by type, nor for a literal written there without such a method, nor for an object of
   * a type the language declares (a `Date`, a list of primitives), whose methods are the
   * language's own. Any other object may be the program's.
   */
  protected coercionRuns(expression: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    if (depth > 4) return true;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.NumericLiteral: case k.BigIntLiteral: case k.StringLiteral: case k.NoSubstitutionTemplateLiteral:
      case k.TrueKeyword: case k.FalseKeyword: case k.NullKeyword: case k.RegularExpressionLiteral:
      case k.ArrowFunction: case k.FunctionExpression:
        return false;
      case k.TemplateExpression:
        // Its own spans are judged where they are.
        return false;
      case k.ArrayLiteralExpression:
        return (node as Ast.ArrayLiteralExpression).elements.some((element) => element.kind === k.SpreadElement || this.coercionRuns(element, depth + 1));
      case k.ObjectLiteralExpression:
        return (node as Ast.ObjectLiteralExpression).properties.some((property) => {
          if (property.kind === k.SpreadAssignment) return true;
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          if (name === undefined || COERCION_METHODS.has(name)) return true;
          if (property.kind === k.PropertyAssignment) return this.coercionRuns((property as Ast.PropertyAssignment).initializer, depth + 1);
          if (property.kind === k.ShorthandPropertyAssignment) return this.coercionRuns((property as Ast.ShorthandPropertyAssignment).name, depth + 1);
          return property.kind !== k.MethodDeclaration;
        });
    }
    return this.typeCoercionRuns(this.typeAt(node), 0);
  }

  /** `coercionRuns` by type: a primitive, or an object of a type the language declares (and lists of them), runs nothing of the program's. */
  private typeCoercionRuns(type: Sync.Type, depth: number): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (depth > 4) return true;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.typeCoercionRuns(member, depth + 1));
    if (!this.mayBeObject(type)) return false;
    if (!(type.flags & TypeFlags.Object)) return true;
    if (this.facts.isList(type)) {
      return this.facts.typeArguments(type).some((element) => this.typeCoercionRuns(element, depth + 1));
    }
    // A function converts with `Function.prototype.toString`, unless it has a method of its own.
    const symbol = type.getSymbol();
    return !symbol || !this.libraryType(symbol);
  }

  /** Whether `await` of a value may run the program's code: a thenable that is no promise of the language. */
  protected awaitRuns(expression: Ast.Node): boolean {
    return this.awaitTypeRuns(this.typeAt(this.skipOuter(expression)));
  }

  /** `awaitRuns` by type. */
  protected awaitTypeRuns(awaited: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.checker.getNonNullableType(awaited);
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => {
      if (!this.mayBeObject(member)) return false;
      const symbol = member.getSymbol();
      return !(symbol?.name === 'Promise' && this.libraryType(symbol));
    });
  }

  /**
   * Whether a type's symbol is the library's: declared in a default lib file, and elsewhere only by interfaces that add
   * to it (`declare global { interface Promise<T> { ... } }`), which change its type, not what runs (QA13 #17).
   */
  protected libraryType(symbol: Sync.Symbol): boolean {
    return this.libraryDeclarations(symbol.declarations);
  }

  /**
   * `libraryType` by declarations: some in a default lib file, the others only types an interface adds (an interface, or a
   * member of one: a member merges only with the members of interfaces of the same name). A patched prototype
   * (`Array.prototype.x = ...`) is outside the model (SOUNDNESS.md).
   */
  protected libraryDeclarations(handles: Sync.Symbol['declarations']): boolean {
    return this.declaredBy(handles, (path) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(path));
  }

  /** Whether a symbol's code is out of sight: declared in a package or a declaration file, and in the project only by types an interface adds (as `libraryDeclarations`). */
  protected outOfSight(handles: Sync.Symbol['declarations']): boolean {
    return this.declaredBy(handles, isExternalPath);
  }

  /** Some declaration in a file `where` accepts, the others only interfaces or their members, which add types and no code. */
  private declaredBy(handles: Sync.Symbol['declarations'], where: (path: string) => boolean): boolean {
    const k = this.kind;
    const typesOnly = (kind: number) => kind === k.InterfaceDeclaration || kind === k.PropertySignature || kind === k.MethodSignature ||
      kind === k.CallSignature || kind === k.ConstructSignature || kind === k.IndexSignature;
    return handles.some((handle) => where(handle.path)) && handles.every((handle) => where(handle.path) || typesOnly(handle.kind));
  }

  /**
   * Whether `x instanceof C` may run the program's code: `C` is a class of the project
   * with a static `[Symbol.hasInstance]` (or extends one), or a value out of sight. A
   * class the language declares (`Error`) runs its own.
   */
  private hasInstanceRuns(constructor: Ast.Node): boolean {
    const k = this.kind;
    const classes = this.classesOf(this.skipOuter(constructor));
    if (classes.length) {
      const own = classes.some((made) => made.members.some((member) => {
        const name = (member as Ast.MethodDeclaration).name;
        return !!name && name.kind === k.ComputedPropertyName && /hasInstance/.test(this.foreignText(name));
      }));
      const base = (classes.at(-1)!.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword)?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
      return own || (!!base && this.hasInstanceRuns(base));
    }
    return !this.libraryDeclarations(this.calleeTarget(constructor)?.symbol?.declarations ?? []);
  }

  /**
   * Whether a call of code out of sight (a built-in, a hook, a library) is handed a
   * function it may run before it returns that may run code out of sight: one whose code
   * is out of sight (a parameter, a prop, what a library returned), or a function of the
   * project that runs such code. Only arguments where the callee's declared parameter is a
   * function count (`forEach(callbackfn)`, `useMemo(factory)`, `new Promise(executor)`,
   * `useState(init)`), not a value it stores (`list.push(f)`). A function written in place
   * is judged where it is written (see `windowCallsIn`), and one of the parameters of
   * `owner` its callers check, when `owner` calls it right away (`FieldWrites.callsNow`).
   */
  private handsHidden(
    call: Ast.CallExpression | Ast.NewExpression, args: readonly Ast.Node[], owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
  ): boolean {
    const k = this.kind;
    if (call.kind !== k.CallExpression && call.kind !== k.NewExpression) return false;
    const callsNow = owner && owner.body ? this.fieldWrites(owner).callsNow : [];
    for (const [index, arg] of args.entries()) {
      const value = this.skipOuter(arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg);
      if (this.isFunctionLiteral(value)) continue;
      const type = this.withoutNullish(this.typeAt(value));
      if (!this.facts.callSignaturesOf(type).length) {
        // An object, list or instance holding functions (`lib.run({ onItem: f })`, `[f, g]`, `new Runner(f)`) the library may call.
        if (this.takesHolderAt(call, arg.kind === k.SpreadElement ? undefined : index) && this.holdsHidden(value, owner, depth, pending, 0)) return true;
        continue;
      }
      if (!this.takesFunctionAt(call, arg.kind === k.SpreadElement ? undefined : index)) continue;
      const own = owner ? this.ownParamPath(value, owner) : undefined;
      if (own && callsNow.some((entry) => entry.index === own.index && entry.path.join('\0') === own.path.join('\0'))) continue;
      const fns = this.functionsOf(value);
      if (!fns.length || this.followedOpaque(fns, undefined, owner, depth, pending)) return true;
    }
    return false;
  }
}
