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
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { inWindow, neverEscaped } from './write-window.ts';
import { chainOf } from '../places/aliases.ts';
import { declarationOf, prefetchSymbols, symbolAt, typeAt } from '../checker-access.ts';
import { isFunctionBoundary, isFunctionLiteral, literalKey, skipOuter } from '../syntax-helpers.ts';
import { runByHidden, runsNow } from '../places/field-sites.ts';
import { accessorLeaves, builtins, classDefinitionParts, definedAccessorsOf, handsOn, holdsHidden, iterationLeaves, takesFunctionAt, takesHolderAt } from './hidden-holders.ts';
import { generatedEntry } from '../operations/executor-calls.ts';
import { calleeTarget, signalRead } from '../returns/settled-bindings.ts';
import { classesOf, fieldWrites, invokedBy } from '../places/called-classes.ts';
import { baseClassesOf, constructedOpaque, followedOpaque } from './opaque-runs.ts';
import { calleeBodies, functionsOf } from '../fragment-arguments.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { mayBeObject } from '../places/defaults.ts';
import { foreignText } from '../places/storage.ts';
import { ownParamPath } from '../callbacks/parameter-paths.ts';

/**
 * A call in the window of a guard that the compiler cannot prove leaves what the guard
 * reads alone, which widens it: one of a function it cannot see (a bound function, a
 * function held in a prop or made by another call), unless every object the guard reads
 * is a local that never escaped; or one of a library that is handed one of them. Calls
 * of the project's functions are followed (their writes are sites); those of the
 * language's built-ins, of hooks, and of the generated module are known.
 */
export function opaqueCall(mod: ModuleAnalysis, reference: Ast.Node, meta: OperationMeta, roots: ReadonlySet<string>, once: boolean): StaleWrite | undefined {
  const boundary = meta.boundary;
  if (!boundary) return undefined;
  const calls = windowCallsIn(mod, boundary);
  if (!calls.length) return undefined;
  let local: boolean | undefined;
  for (const { call, site } of calls) {
    if (call.pos < meta.callStart || within(call, meta.call)) continue;
    const pseudo: FieldSite = { names: ANY_NAMES, at: call, site };
    if (!inWindow(mod, pseudo, reference, meta, once, 'guard')) continue;
    const verdict = callLeaves(mod, call, roots);
    if (verdict === 'leaves') continue;
    if (verdict === 'opaque') {
      // Every object on the way to the value read, not only the first (`local.settings.on`).
      local ??= (() => {
        const { root, steps } = chainOf(mod, reference);
        const first = root.kind === mod.kind.Identifier ? declarationOf(mod, root) : undefined;
        return [...roots].every((key) => {
          const declaration = mod.rootDeclarations.get(key);
          return neverEscaped(mod, declaration, boundary, first && same(first, declaration!) ? steps : []);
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
export function windowCallsIn(mod: ModuleAnalysis, fn: Ast.Node): readonly { call: WindowCall; site: Ast.Node }[] {
  const key = keyOf(fn);
  const known = mod.windowCalls.get(key);
  if (known) return known;
  const k = mod.kind;
  const out: { call: WindowCall; site: Ast.Node }[] = [];
  const accesses: { call: WindowCall; site: Ast.Node }[] = [];
  const visit = (node: Ast.Node, site: Ast.Node | undefined) => {
    if (!same(node, fn)) {
      if (isFunctionBoundary(mod, node)) {
        const now = runsNow(mod, node) ?? runByHidden(mod, node);
        if (!now || now === 'never') return;
        node.forEachChild((child) => visit(child, site ?? now));
        return;
      }
      if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) {
        // Defining a class runs its decorators, its `extends` expression, computed member
        // names, static initializers and static blocks; its methods run on its instances.
        for (const part of classDefinitionParts(mod, node as Ast.ClassLikeDeclaration)) visit(part, site);
        return;
      }
    }
    if (node.kind === k.CallExpression || node.kind === k.NewExpression || node.kind === k.TaggedTemplateExpression || node.kind === k.ForOfStatement ||
        node.kind === k.SpreadElement || implicitRun(mod, node)) {
      out.push({ call: node as WindowCall, site: site ?? node });
    } else if (node.kind === k.PropertyAccessExpression) {
      accesses.push({ call: node as Ast.PropertyAccessExpression, site: site ?? node });
    }
    node.forEachChild((child) => visit(child, site));
  };
  visit(fn, undefined);
  // A getter or setter of the project runs where its property is read or written.
  prefetchSymbols(mod, accesses.map(({ call }) => (call as Ast.PropertyAccessExpression).name));
  const { SymbolFlags } = mod.host.backend.sync;
  for (const access of accesses) {
    const symbol = symbolAt(mod, (access.call as Ast.PropertyAccessExpression).name);
    if (symbol && symbol.flags & SymbolFlags.Accessor && symbol.declarations.some((handle) => !isExternalPath(handle.path))) out.push(access);
    // A getter or setter `Object.defineProperty` put on the object (`definedAccessors`).
    else if (definedAccessorsOf(mod, (access.call as Ast.PropertyAccessExpression).expression)) out.push(access);
  }
  out.sort((a, b) => a.call.pos - b.call.pos);
  mod.windowCalls.set(key, out);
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
export function callLeaves(mod: ModuleAnalysis, 
  call: WindowCall,
  roots: ReadonlySet<string> | 'any',
  owner?: FnNode,
  depth = 0,
  pending?: Set<string>,
  handed?: Set<number>,
): 'leaves' | 'touches' | 'opaque' {
  const k = mod.kind;
  if (implicitRun(mod, call)) return implicitLeaves(mod, call, owner, depth, pending);
  if (call.kind === k.ForOfStatement) return iterationLeaves(mod, (call as Ast.ForOfStatement).expression);
  if (call.kind === k.SpreadElement) return iterationLeaves(mod, (call as Ast.SpreadElement).expression);
  if (call.kind === k.PropertyAccessExpression) return accessorLeaves(mod, call as Ast.PropertyAccessExpression, owner, depth, pending, roots, handed);
  if (call.kind === k.CallExpression && generatedEntry(mod, call as Ast.CallExpression)) return 'leaves';
  // `count.peek()` reads the signal, as `count.value` does: it writes nothing.
  if (call.kind === k.CallExpression && signalRead(mod, call as Ast.CallExpression)) return 'leaves';
  // A tagged template calls its tag with the strings and the values.
  const tagged = call.kind === k.TaggedTemplateExpression ? call as Ast.TaggedTemplateExpression : undefined;
  const callee = tagged ? tagged.tag : (call as Ast.CallExpression).expression;
  const args: readonly Ast.Node[] = tagged
    ? tagged.template.kind === k.TemplateExpression ? (tagged.template as Ast.TemplateExpression).templateSpans.map((span) => span.expression) : []
    : (call as Ast.CallExpression).arguments ?? [];
  const target = calleeTarget(mod, callee);
  const handles = target?.symbol?.declarations ?? [];
  if (handles.some((handle) => handle.path === mod.host.generatedPath)) return 'leaves';
  // `super(...)` and `new C(...)` of project classes: their constructors and field initializers run.
  const made = call.kind === k.NewExpression ? classesOf(mod, skipOuter(mod, callee))
    : skipOuter(mod, callee).kind === k.SuperKeyword ? baseClassesOf(mod, call) : undefined;
  if (made?.length) return constructedOpaque(mod, made, args, owner, depth, pending, roots, handed) ? 'opaque' : 'leaves';
  const invoked = tagged ? undefined : invokedBy(mod, call as Ast.CallExpression);
  const bodies = tagged ? functionsOf(mod, callee) : invoked ? functionsOf(mod, invoked.fn) : calleeBodies(mod, call as Ast.CallExpression);
  // The tag gets the strings first: what it calls of its arguments is not known.
  if (bodies.length) return followedOpaque(mod, bodies, tagged ? undefined : invoked ? invoked.args : args, owner, depth, pending, roots, handed) ? 'opaque' : 'leaves';
  // `f.call(self, ...)` of a function out of sight: as a call of it.
  const handled = invoked ? calleeTarget(mod, invoked.fn)?.symbol?.declarations ?? [] : handles;
  if (!outOfSight(mod, handled)) return 'opaque';
  // Code out of sight runs what it is handed: a function whose code is out of sight too, or one of the project's that runs such code.
  const later = LATER_BUILTINS.has(target?.text ?? '') || LATER_HOOKS.has(target?.text ?? '');
  if (!invoked && !later && handsHidden(mod, call as Ast.CallExpression | Ast.NewExpression, args, owner, depth, pending)) return 'opaque';
  // `run.call(list, f)` with `const run = [].forEach`: what it is handed, whatever it calls.
  if (invoked && (invoked.args ?? args).some((arg) => {
    const value = skipOuter(mod, arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg);
    return !isFunctionLiteral(mod, value) && mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, value))).length > 0 &&
      (!functionsOf(mod, value).length || followedOpaque(mod, functionsOf(mod, value), undefined, owner, depth, pending));
  })) return 'opaque';
  if (libraryDeclarations(mod, handled)) return builtinLeaves(callee, args, builtins(mod));
  if (invoked) return 'opaque';
  if (/^use[A-Z]/.test(target!.symbol!.name)) return 'leaves';
  // A library function sees what it is given: an object of `roots`, or something holding one.
  const given = [...args, ...(target?.receiver ? [target.receiver] : [])];
  return given.some((value) => handsOn(mod, value, roots, owner, handed)) ? 'touches' : 'leaves';
}

/**
 * Code the language runs at a node without a call written there, which may be the
 * program's: a coercion of an operand to a primitive (`+v`, `v + ''`, `v < 1`, `v == 1`,
 * `${v}`, `o[v]`, `v++`, which run `valueOf`, `toString` or `Symbol.toPrimitive`), `await`
 * (a thenable's `then`), `instanceof` (`Symbol.hasInstance`), array destructuring and
 * `yield*` (an iterator), a decorator, and a `using` declaration (`Symbol.dispose`).
 * Judged by `implicitLeaves`.
 */
function implicitRun(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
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
      return coercingOperators(mod).has((node as Ast.BinaryExpression).operatorToken.kind) || (node as Ast.BinaryExpression).operatorToken.kind === k.InstanceOfKeyword ||
        (node as Ast.BinaryExpression).operatorToken.kind === k.InKeyword ||
        // `[a] = it`: a destructuring assignment iterates.
        ((node as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken && skipOuter(mod, (node as Ast.BinaryExpression).left).kind === k.ArrayLiteralExpression);
    case k.TemplateExpression:
      return node.parent?.kind !== k.TaggedTemplateExpression;
    case k.ElementAccessExpression:
      return literalKey(mod, (node as Ast.ElementAccessExpression).argumentExpression) === undefined;
    case k.YieldExpression:
      return !!(node as Ast.YieldExpression).asteriskToken;
    case k.VariableDeclaration: {
      const variable = node as Ast.VariableDeclaration;
      const using = !!node.parent && !!(node.parent.flags & mod.host.backend.ast.NodeFlags.Using);
      return using || (variable.name.kind === k.ArrayBindingPattern && !!variable.initializer);
    }
    default:
      return false;
  }
}

/** Operators that convert their operands to primitives, which may run `valueOf` or `toString` of an object. */
function coercingOperators(mod: ModuleAnalysis): ReadonlySet<number> {
  if (mod.coercing) return mod.coercing;
  const k = mod.kind;
  return (mod.coercing = new Set<number>([
    k.PlusToken, k.MinusToken, k.AsteriskToken, k.SlashToken, k.PercentToken, k.AsteriskAsteriskToken,
    k.AmpersandToken, k.BarToken, k.CaretToken, k.LessThanLessThanToken, k.GreaterThanGreaterThanToken, k.GreaterThanGreaterThanGreaterThanToken,
    k.LessThanToken, k.GreaterThanToken, k.LessThanEqualsToken, k.GreaterThanEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken,
    k.PlusEqualsToken, k.MinusEqualsToken, k.AsteriskEqualsToken, k.SlashEqualsToken, k.PercentEqualsToken, k.AsteriskAsteriskEqualsToken,
    k.AmpersandEqualsToken, k.BarEqualsToken, k.CaretEqualsToken, k.LessThanLessThanEqualsToken, k.GreaterThanGreaterThanEqualsToken,
    k.GreaterThanGreaterThanGreaterThanEqualsToken,
  ]));
}

/** What code `implicitRun` names runs: the language's own (`leaves`), or code that may be the program's (`opaque`). */
function implicitLeaves(mod: ModuleAnalysis, node: Ast.Node, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined): 'leaves' | 'opaque' {
  const k = mod.kind;
  const verdict = (runs: boolean) => (runs ? 'opaque' : 'leaves');
  switch (node.kind) {
    case k.PrefixUnaryExpression:
      return verdict(coercionRuns(mod, (node as Ast.PrefixUnaryExpression).operand));
    case k.PostfixUnaryExpression:
      return verdict(coercionRuns(mod, (node as Ast.PostfixUnaryExpression).operand));
    case k.TemplateExpression:
      return verdict((node as Ast.TemplateExpression).templateSpans.some((span) => coercionRuns(mod, span.expression)));
    case k.ElementAccessExpression:
      return verdict(coercionRuns(mod, (node as Ast.ElementAccessExpression).argumentExpression));
    case k.YieldExpression:
      return (node as Ast.YieldExpression).expression ? iterationLeaves(mod, (node as Ast.YieldExpression).expression!) : 'leaves';
    case k.AwaitExpression:
      return verdict(awaitRuns(mod, (node as Ast.AwaitExpression).expression));
    case k.Decorator: {
      // `@dec` calls `dec` with the class; `@dec(x)` is a call of its own, and calls what it returns.
      const expression = skipOuter(mod, (node as Ast.Decorator).expression);
      const bodies = expression.kind === k.CallExpression ? [] : functionsOf(mod, expression);
      return bodies.length && !followedOpaque(mod, bodies, undefined, owner, depth, pending) ? 'leaves' : 'opaque';
    }
    case k.VariableDeclaration: {
      const variable = node as Ast.VariableDeclaration;
      // Disposal runs `Symbol.dispose` of what it holds when the block is left.
      if (node.parent && node.parent.flags & mod.host.backend.ast.NodeFlags.Using) return 'opaque';
      return iterationLeaves(mod, variable.initializer!);
    }
    case k.BinaryExpression: {
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if (operator === k.EqualsToken) return iterationLeaves(mod, binary.right);
      if (operator === k.InstanceOfKeyword) return verdict(hasInstanceRuns(mod, binary.right));
      if (operator === k.InKeyword) return verdict(coercionRuns(mod, binary.left));
      if (operator === k.EqualsEqualsToken || operator === k.ExclamationEqualsToken) {
        // Against `null` or `undefined`, nothing is converted.
        const nullish = (side: Ast.Node) => {
          const value = skipOuter(mod, side);
          return value.kind === k.NullKeyword || (value.kind === k.Identifier && (value as Ast.Identifier).text === 'undefined');
        };
        if (nullish(binary.left) || nullish(binary.right)) return 'leaves';
      }
      return verdict(coercionRuns(mod, binary.left) || coercionRuns(mod, binary.right));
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
export function coercionRuns(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): boolean {
  const k = mod.kind;
  if (depth > 4) return true;
  const node = skipOuter(mod, expression);
  switch (node.kind) {
    case k.NumericLiteral: case k.BigIntLiteral: case k.StringLiteral: case k.NoSubstitutionTemplateLiteral:
    case k.TrueKeyword: case k.FalseKeyword: case k.NullKeyword: case k.RegularExpressionLiteral:
    case k.ArrowFunction: case k.FunctionExpression:
      return false;
    case k.TemplateExpression:
      // Its own spans are judged where they are.
      return false;
    case k.ArrayLiteralExpression:
      return (node as Ast.ArrayLiteralExpression).elements.some((element) => element.kind === k.SpreadElement || coercionRuns(mod, element, depth + 1));
    case k.ObjectLiteralExpression:
      return (node as Ast.ObjectLiteralExpression).properties.some((property) => {
        if (property.kind === k.SpreadAssignment) return true;
        const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
        if (name === undefined || COERCION_METHODS.has(name)) return true;
        if (property.kind === k.PropertyAssignment) return coercionRuns(mod, (property as Ast.PropertyAssignment).initializer, depth + 1);
        if (property.kind === k.ShorthandPropertyAssignment) return coercionRuns(mod, (property as Ast.ShorthandPropertyAssignment).name, depth + 1);
        return property.kind !== k.MethodDeclaration;
      });
  }
  return typeCoercionRuns(mod, typeAt(mod, node), 0);
}

/** `coercionRuns` by type: a primitive, or an object of a type the language declares (and lists of them), runs nothing of the program's. */
function typeCoercionRuns(mod: ModuleAnalysis, type: Sync.Type, depth: number): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  if (depth > 4) return true;
  if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => typeCoercionRuns(mod, member, depth + 1));
  if (!mayBeObject(mod, type)) return false;
  if (!(type.flags & TypeFlags.Object)) return true;
  if (mod.facts.isList(type)) {
    return mod.facts.typeArguments(type).some((element) => typeCoercionRuns(mod, element, depth + 1));
  }
  // A function converts with `Function.prototype.toString`, unless it has a method of its own.
  const symbol = type.getSymbol();
  return !symbol || !libraryType(mod, symbol);
}

/** Whether `await` of a value may run the program's code: a thenable that is no promise of the language. */
export function awaitRuns(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  return awaitTypeRuns(mod, typeAt(mod, skipOuter(mod, expression)));
}

/** `awaitRuns` by type. */
export function awaitTypeRuns(mod: ModuleAnalysis, awaited: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const type = mod.checker.getNonNullableType(awaited);
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  return members.some((member) => {
    if (!mayBeObject(mod, member)) return false;
    const symbol = member.getSymbol();
    return !(symbol?.name === 'Promise' && libraryType(mod, symbol));
  });
}

/**
 * Whether a type's symbol is the library's: declared in a default lib file, and elsewhere only by interfaces that add
 * to it (`declare global { interface Promise<T> { ... } }`), which change its type, not what runs (QA13 #17).
 */
export function libraryType(mod: ModuleAnalysis, symbol: Sync.Symbol): boolean {
  return libraryDeclarations(mod, symbol.declarations);
}

/**
 * `libraryType` by declarations: some in a default lib file, the others only types an interface adds (an interface, or a
 * member of one: a member merges only with the members of interfaces of the same name). A patched prototype
 * (`Array.prototype.x = ...`) is outside the model (SOUNDNESS.md).
 */
export function libraryDeclarations(mod: ModuleAnalysis, handles: Sync.Symbol['declarations']): boolean {
  return declaredBy(mod, handles, (path) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(path));
}

/** Whether a symbol's code is out of sight: declared in a package or a declaration file, and in the project only by types an interface adds (as `libraryDeclarations`). */
export function outOfSight(mod: ModuleAnalysis, handles: Sync.Symbol['declarations']): boolean {
  return declaredBy(mod, handles, isExternalPath);
}

/** Some declaration in a file `where` accepts, the others only interfaces or their members, which add types and no code. */
function declaredBy(mod: ModuleAnalysis, handles: Sync.Symbol['declarations'], where: (path: string) => boolean): boolean {
  const k = mod.kind;
  const typesOnly = (kind: number) => kind === k.InterfaceDeclaration || kind === k.PropertySignature || kind === k.MethodSignature ||
    kind === k.CallSignature || kind === k.ConstructSignature || kind === k.IndexSignature;
  return handles.some((handle) => where(handle.path)) && handles.every((handle) => where(handle.path) || typesOnly(handle.kind));
}

/**
 * Whether `x instanceof C` may run the program's code: `C` is a class of the project
 * with a static `[Symbol.hasInstance]` (or extends one), or a value out of sight. A
 * class the language declares (`Error`) runs its own.
 */
function hasInstanceRuns(mod: ModuleAnalysis, constructor: Ast.Node): boolean {
  const k = mod.kind;
  const classes = classesOf(mod, skipOuter(mod, constructor));
  if (classes.length) {
    const own = classes.some((made) => made.members.some((member) => {
      const name = (member as Ast.MethodDeclaration).name;
      return !!name && name.kind === k.ComputedPropertyName && /hasInstance/.test(foreignText(mod, name));
    }));
    const base = (classes.at(-1)!.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword)?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
    return own || (!!base && hasInstanceRuns(mod, base));
  }
  return !libraryDeclarations(mod, calleeTarget(mod, constructor)?.symbol?.declarations ?? []);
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
function handsHidden(mod: ModuleAnalysis, 
  call: Ast.CallExpression | Ast.NewExpression, args: readonly Ast.Node[], owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
): boolean {
  const k = mod.kind;
  if (call.kind !== k.CallExpression && call.kind !== k.NewExpression) return false;
  const callsNow = owner && owner.body ? fieldWrites(mod, owner).callsNow : [];
  for (const [index, arg] of args.entries()) {
    const value = skipOuter(mod, arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg);
    if (isFunctionLiteral(mod, value)) continue;
    const type = withoutNullish(mod, typeAt(mod, value));
    if (!mod.facts.callSignaturesOf(type).length) {
      // An object, list or instance holding functions (`lib.run({ onItem: f })`, `[f, g]`, `new Runner(f)`) the library may call.
      if (takesHolderAt(mod, call, arg.kind === k.SpreadElement ? undefined : index) && holdsHidden(mod, value, owner, depth, pending, 0)) return true;
      continue;
    }
    if (!takesFunctionAt(mod, call, arg.kind === k.SpreadElement ? undefined : index)) continue;
    const own = owner ? ownParamPath(mod, value, owner) : undefined;
    if (own && callsNow.some((entry) => entry.index === own.index && entry.path.join('\0') === own.path.join('\0'))) continue;
    const fns = functionsOf(mod, value);
    if (!fns.length || followedOpaque(mod, fns, undefined, owner, depth, pending)) return true;
  }
  return false;
}

