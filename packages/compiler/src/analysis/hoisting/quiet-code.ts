/**
 * Whether code may throw when it runs earlier than written: member reads, calls, iteration, defaults.
 */
import type { FnNode, Throwing } from '../analysis-types.ts';
import { HOOK_MODULES, HOOKS_THAT_DO_NOT_THROW, QUIET, QUIET_ITERABLES, SIGNAL_PATH, THROWS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isFnNode, isFunctionBoundary, isFunctionLiteral, isWrapper, literalKey, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, prefetchSymbols, prefetchTypes, signatureOf, symbolAt, typeAt } from '../checker-access.ts';
import { mayBeNullish, testedReferences } from '../places/passed-arguments.ts';
import { isAssignment } from '../bindings/assignments.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { declaredTypes, exitsOf, pureCall, quietLibraryCall, typeofObjectReferences } from './pure-calls.ts';
import { classesOf } from '../places/called-classes.ts';
import { signalRead } from '../returns/settled-bindings.ts';
import { baseClassesOf } from '../writes/opaque-runs.ts';
import { implementationOf, referenceText } from '../fragment-arguments.ts';
import { isGlobalObject } from '../spreads/held-values.ts';
import { libraryType } from '../writes/opaque-calls.ts';
import { functionsCalled, mayBeProjectFunction, valueCallees } from '../callbacks/function-values.ts';
import { writtenArguments } from '../returns/returned-values.ts';

/** The parts of `a && b && c` holding (positive), or of `a || b` failing: each must. */
export function partsOf(mod: ModuleAnalysis, expression: Ast.Node, positive: boolean): Ast.Node[] {
  const inner = skipOuter(mod, expression);
  if (inner.kind === mod.kind.BinaryExpression && (inner as Ast.BinaryExpression).operatorToken.kind === (positive ? mod.kind.AmpersandAmpersandToken : mod.kind.BarBarToken)) {
    return [...partsOf(mod, (inner as Ast.BinaryExpression).left, positive), ...partsOf(mod, (inner as Ast.BinaryExpression).right, positive)];
  }
  return [expression];
}

/** A test that an object is there (`todo`, `p.user`, `!viewer`): a value typed as an object, or null or undefined. */
export function existenceTest(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  let test = skipOuter(mod, node);
  while (test.kind === k.PrefixUnaryExpression && (test as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) test = skipOuter(mod, (test as Ast.PrefixUnaryExpression).operand);
  if (test.kind !== k.Identifier && test.kind !== k.PropertyAccessExpression && test.kind !== k.ElementAccessExpression) return false;
  return typedAsObject(mod, test);
}

/** Whether a value is typed as an object, or null or undefined. */
export function typedAsObject(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const type = typeAt(mod, node);
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  const present = members.filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
  return present.length > 0 && present.every((member) => !!(member.flags & (TypeFlags.Object | TypeFlags.NonPrimitive | TypeFlags.Intersection)));
}

/**
 * The first of the statements run between the query start and a read (see `guardsOnPath`) that may throw (see
 * `codeMayThrow`): a call, a getter or setter that may, a read of what `!` says is there (`ids.at(0)!.length`,
 * `ids[0].length`: a list may be empty), or code of a kind not known not to (QA12 #2: `${value}` of an object, a
 * pattern of `value!`, a spread or `for...of` of an iterable, `in`). A value that can throw must not run before it:
 * where the code throws, the source never gets to the value, and evaluated first the value would throw its own error
 * in place of the one the code throws (a RangeError for `1n / n` where `JSON.parse` throws a SyntaxError: what catches
 * the one may not catch the other).
 */
export function throwingCallIn(mod: ModuleAnalysis, statements: readonly Ast.Node[]): Ast.Node | undefined {
  prefetchMembers(mod, statements);
  return statements.find((statement) => codeMayThrow(mod, [statement], 'before').throws);
}

/** A property read runs a getter, an assignment a setter: asked of the checker at once, for `codeMayThrow`. */
function prefetchMembers(mod: ModuleAnalysis, roots: readonly Ast.Node[]): void {
  const k = mod.kind;
  const members: Ast.Node[] = [];
  const collect = (node: Ast.Node) => {
    if (isFunctionBoundary(mod, node)) return;
    if (node.kind === k.PropertyAccessExpression) members.push((node as Ast.PropertyAccessExpression).name);
    node.forEachChild(collect);
  };
  for (const root of roots) collect(root);
  prefetchSymbols(mod, members);
}

/**
 * For `throwingCallIn`: a read or call of what may not be there although its type says it is: what `!` asserts
 * (`ids.at(0)!.length`, of a value whose type admits null or undefined) or an element of a list (`ids[i].length`).
 */
function readOfMissing(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  if (node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression && node.kind !== k.CallExpression) return false;
  if ((node as Ast.PropertyAccessExpression).questionDotToken) return false;
  let object = (node as Ast.PropertyAccessExpression).expression;
  while (object.kind === k.ParenthesizedExpression) object = (object as Ast.ParenthesizedExpression).expression;
  if (object.kind === k.NonNullExpression) return mayBeNullish(mod, (object as Ast.NonNullExpression).expression);
  if (object.kind !== k.ElementAccessExpression) return false;
  const index = skipOuter(mod, (object as Ast.ElementAccessExpression).argumentExpression);
  // `p['label']` names a member; a number reads an element, which a list may not have.
  if (index.kind === k.StringLiteral || index.kind === k.NoSubstitutionTemplateLiteral) return false;
  return !(object as Ast.ElementAccessExpression).questionDotToken;
}

/**
 * Whether a property read or assignment runs a getter or setter of the project that may throw, like a call: dotted
 * (`box.count`), or by a key (`box['count']`, `box[key]` of a constant key; any accessor the type has where the key is
 * not known). One rule with an object's spread and pattern (`propertiesMayThrow`), QA13 #1.
 */
function accessorMayThrow(mod: ModuleAnalysis, access: Ast.PropertyAccessExpression | Ast.ElementAccessExpression): Throwing {
  const k = mod.kind;
  let parent: Ast.Node = access;
  while (parent.parent && isWrapper(mod, parent.parent)) parent = parent.parent;
  const assigned = !!parent.parent && isAssignment(mod, parent.parent) && same(parent.parent.left, parent);
  const read = !assigned || (parent.parent as Ast.BinaryExpression).operatorToken.kind !== k.EqualsToken;
  if (access.kind === k.ElementAccessExpression) {
    const element = access as Ast.ElementAccessExpression;
    return propertiesMayThrow(mod, element.expression, constantKeys(mod, element.argumentExpression) ?? 'all', read, assigned);
  }
  return accessorSymbolMayThrow(mod, symbolAt(mod, (access as Ast.PropertyAccessExpression).name), read, assigned, false);
}

/** The keys known before the code runs: a literal (`x['count']`, `x[0]`), or those the type of `x[key]`'s key says it can be. */
function constantKeys(mod: ModuleAnalysis, node: Ast.Node): string[] | undefined {
  const literal = literalKey(mod, node);
  if (literal !== undefined) return [literal];
  const { TypeFlags } = mod.host.backend.sync;
  const type = typeAt(mod, skipOuter(mod, node));
  const keys: string[] = [];
  for (const member of type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]) {
    if (!(member.flags & (TypeFlags.StringLiteral | TypeFlags.NumberLiteral))) return undefined;
    keys.push(String((member as Sync.StringLiteralType | Sync.NumberLiteralType).value));
  }
  return keys;
}

/** The accessors reading these properties of a value of a type runs, `all` those it has: of each member of a union. */
function accessorsOf(mod: ModuleAnalysis, of: Sync.Type, names: readonly string[] | 'all'): Sync.Symbol[] {
  const { TypeFlags, SymbolFlags } = mod.host.backend.sync;
  const type = mod.checker.getNonNullableType(of);
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  // A primitive's and a list's (the library's) members are not accessors.
  return members.filter((member) => !!(member.flags & (TypeFlags.Object | TypeFlags.Intersection)) && !mod.facts.isList(member))
    .flatMap((member) => (names === 'all' ? mod.checker.getPropertiesOfType(member) : names.flatMap((name) => mod.facts.propertySymbol(member, name) ?? [])))
    .filter((symbol) => !!(symbol.flags & SymbolFlags.Accessor));
}

/** Whether reading these properties runs a getter, other than a signal's value: that is state, the same in one render. */
const runsGetter = (mod: ModuleAnalysis, of: Sync.Type, names: readonly string[] | 'all'): boolean =>
  accessorsOf(mod, of, names).some((symbol) => !symbol.declarations.every((handle) => SIGNAL_PATH.test(handle.path)));

/** Whether a read by a key (`box['open']`, `box[key]`) runs a getter: any the type has where the key is not known. */
export function keyRunsGetter(mod: ModuleAnalysis, access: Ast.ElementAccessExpression): boolean {
  return runsGetter(mod, typeAt(mod, access.expression), constantKeys(mod, access.argumentExpression) ?? 'all');
}

/** Whether a pattern on a value runs a getter where it takes this path of it (`const { page: { open } } = box`). */
export function pathRunsGetter(mod: ModuleAnalysis, value: Ast.Node, path: readonly string[]): boolean {
  let types = [typeAt(mod, value)];
  for (const name of path) {
    if (types.some((type) => runsGetter(mod, type, [name]))) return true;
    types = types.flatMap((type) => {
      const property = mod.facts.propertySymbol(mod.checker.getNonNullableType(type), name);
      return property ? [mod.checker.getTypeOfSymbol(property)!] : [];
    });
  }
  return false;
}

/**
 * Whether reading properties of a value runs a getter of the project that may throw (or assigning, a setter): those
 * named, `all` its accessors (a key not known), or `own`, those an object's spread or rest pattern copies (`{ ...box }`,
 * `const { ...rest } = box`), which are the object's own: an object literal's, not a class's, which are its
 * prototype's. Each member of a union. A type that declares no accessor runs none (a proxy, or an accessor added with
 * `Object.defineProperty`, is outside the model: see SOUNDNESS.md).
 */
function propertiesMayThrow(mod: ModuleAnalysis, object: Ast.Node, names: readonly string[] | 'all' | 'own', read: boolean, assigned: boolean): Throwing {
  let low = Infinity;
  for (const symbol of accessorsOf(mod, typeAt(mod, object), names === 'own' ? 'all' : names)) {
    const found = accessorSymbolMayThrow(mod, symbol, read, assigned, names === 'own');
    if (found.throws) return THROWS;
    low = Math.min(low, found.low);
  }
  return low === Infinity ? QUIET : { throws: false, low };
}

/** For `accessorMayThrow`, `propertiesMayThrow`: the getter (read) or setter (assigned) a property's symbol declares. */
function accessorSymbolMayThrow(mod: ModuleAnalysis, symbol: Sync.Symbol | undefined, read: boolean, assigned: boolean, own: boolean): Throwing {
  const k = mod.kind;
  if (!symbol || !(symbol.flags & mod.host.backend.sync.SymbolFlags.Accessor)) return QUIET;
  let low = Infinity;
  for (const handle of symbol.declarations) {
    if (!(handle.kind === k.GetAccessor ? read : handle.kind === k.SetAccessor && assigned)) continue;
    // A library's, or one declared without code (`declare class`): it may run anything.
    if (isExternalPath(handle.path)) return THROWS;
    const accessor = handle.resolve() as Ast.AccessorDeclaration | undefined;
    // Copied by a spread: a class's accessors are its prototype's, which a spread does not read.
    if (own && (accessor?.parent?.kind === k.ClassDeclaration || accessor?.parent?.kind === k.ClassExpression)) continue;
    if (!accessor?.body) return THROWS;
    const body = bodyMayThrow(mod, accessor.body);
    if (body.throws) return THROWS;
    low = Math.min(low, body.low);
  }
  return { throws: false, low };
}

/**
 * Whether a function's code may throw (see `codeMayThrow`), its parameters' defaults included. Each body is walked once
 * (`throwingBodies`), however many ways lead to it and however deep. A body still being walked (a cycle: `request` ->
 * `receive` -> `request`) is taken not to throw where it is reached again, as what it throws is found where its walk
 * began; what was found with that assumption waits (`throwingWaiting`) until the walk that began the cycle ends, and
 * gets its answer: the functions of a cycle each reach all the others, so they throw alike.
 */
function bodyMayThrow(mod: ModuleAnalysis, body: Ast.Node): Throwing {
  const key = keyOf(body);
  const known = mod.throwingBodies.get(key);
  if (known !== undefined) return known ? THROWS : QUIET;
  const waiting = mod.throwingWaiting.get(key);
  if (waiting !== undefined) return { throws: false, low: waiting };
  const walking = mod.throwingWalk.indexOf(key);
  if (walking >= 0) return { throws: false, low: walking };
  const index = mod.throwingWalk.push(key) - 1;
  const mark = mod.throwingWaiting.size;
  // Its parameters' patterns run as its code does, when it is called (QA12 #3); their defaults where a call leaves the
  // argument undefined, as that call is walked (`defaultsMayThrow`, QA13 #5).
  const fn = body.parent;
  const roots = fn && (isFunctionBoundary(mod, fn)) ? [...(fn as Ast.SignatureDeclaration).parameters, body] : [body];
  let found: Throwing;
  try {
    prefetchMembers(mod, roots);
    found = codeMayThrow(mod, roots, 'body');
  } finally {
    mod.throwingWalk.pop();
  }
  const { throws, low } = found;
  const since = [...mod.throwingWaiting.keys()].slice(mark);
  // The walk that began a cycle, or one that throws: what waited in it has its answer. (What it walked that waits on
  // a walk below it is in one cycle with it: it reaches what is below, which reaches it.)
  if (throws || low >= index) {
    mod.throwingBodies.set(key, throws);
    for (const other of since) {
      mod.throwingBodies.set(other, throws);
      mod.throwingWaiting.delete(other);
    }
    return throws ? THROWS : QUIET;
  }
  // Waits on a walk below it, as does what waited on this one.
  for (const other of since) mod.throwingWaiting.set(other, Math.min(mod.throwingWaiting.get(other)!, low));
  mod.throwingWaiting.set(key, low);
  return { throws: false, low };
}

/**
 * Whether code may throw, by one model of how it runs, shared by a value hoisted to where the query starts
 * (`throwsOtherwise`), the code run before it (`throwingCallIn`) and the functions that code calls (`bodyMayThrow`).
 * A closed list: the kinds of code that cannot throw by themselves are listed below, with what they cannot throw on
 * (an operand's type); any other kind may (`delete`, `await`, `yield`, `instanceof`, a class, a decorator, `using`,
 * `with`). Converting a value to a primitive (`${value}`, `a + b`, `a < b`, `a == b`, a computed key) may throw on an
 * object (its `toString` or `valueOf` runs), a symbol or what may be anything; spreading, `for...of` and an array
 * pattern on what is not a list, string, `Set` or `Map` (its iterator runs); an object pattern on what may be null or
 * undefined. A property read runs the project's getter it names (`accessorMayThrow`) and nothing else (a proxy is
 * assumed not to be handed where a type is declared). `mode`: `before`, the statements run before the value, where
 * a `throw` or an `if` that exits is a guard (see `guardsOnPath`); `body`, a function's code, its parameters'
 * defaults and patterns included; `value`, the hoisted value, where a call is a signal's read and a property of
 * null is `mayThrow`'s. Calls are followed in `before` and `body` (`callMayThrow`), as is a read of what `!` says is
 * there (`readOfMissing`); getters and setters in all three, a hoisted value's too (QA13 #16), but a signal's `value`.
 */
export function codeMayThrow(mod: ModuleAnalysis, roots: readonly Ast.Node[], mode: 'before' | 'body' | 'value'): Throwing {
  const w = new ThrowWalk(mode, mod.host.backend.sync.TypeFlags);
  for (const root of roots) throwVisit(mod, w, root);
  if (w.throws) return THROWS;
  if ((w.checks.length || w.ins.length) && throwsByType(mod, w)) return THROWS;
  return w.low === Infinity ? QUIET : { throws: false, low: w.low };
}

function throwFollow(mod: ModuleAnalysis, w: ThrowWalk, found: Throwing): void {
  if (found.throws) w.throws = true;
  else w.low = Math.min(w.low, found.low);
}

// Converted to a primitive: an object runs its `valueOf` or `toString`.
function throwCoerce(mod: ModuleAnalysis, w: ThrowWalk, node: Ast.Node, flags = w.symbol): void {
  const { mode, checks } = w;
  checks.push({ node, flags, objects: true, declared: mode === 'value' });
}

// An object pattern of what `!` says is there, or of an element a list may not have (as `readOfMissing`).
function throwAsserted(mod: ModuleAnalysis, w: ThrowWalk, source: Ast.Node | undefined): boolean {
  const k = mod.kind;
  const { calls } = w;
  if (!source || !calls) return false;
  let node = source;
  while (node.kind === k.ParenthesizedExpression) node = (node as Ast.ParenthesizedExpression).expression;
  if (node.kind === k.NonNullExpression) return mayBeNullish(mod, (node as Ast.NonNullExpression).expression);
  if (node.kind !== k.ElementAccessExpression || (node as Ast.ElementAccessExpression).questionDotToken) return false;
  const index = skipOuter(mod, (node as Ast.ElementAccessExpression).argumentExpression);
  return index.kind !== k.StringLiteral && index.kind !== k.NoSubstitutionTemplateLiteral;
}

// An object pattern reads the properties it names, and a rest element the object's own (QA13 #2).
// (A name not known, `{ [key]: value }`, may be any of its accessors.)
function throwNamed(mod: ModuleAnalysis, w: ThrowWalk, names: readonly (string | undefined)[], rest: boolean, source: Ast.Node): void {
  const { calls } = w;
  if (!calls) return;
  if (rest) throwFollow(mod, w, propertiesMayThrow(mod, source, 'own', true, false));
  if (names.length) throwFollow(mod, w, propertiesMayThrow(mod, source, names.includes(undefined) ? 'all' : names as string[], true, false));
}

function throwPattern(mod: ModuleAnalysis, w: ThrowWalk, name: Ast.Node | undefined, source: Ast.Node | undefined): void {
  if (!name) return; // an item its pattern skips: `const [, setX] = ...`
  const k = mod.kind;
  const { checks } = w;
  if (name.kind === k.ObjectBindingPattern) {
    if (throwAsserted(mod, w, source)) w.throws = true;
    else checks.push({ node: name, flags: 0, present: true });
    const elements = (name as Ast.ObjectBindingPattern).elements;
    throwNamed(mod, w, elements.filter((element) => !element.dotDotDotToken).map((element) => nameOfProperty(mod, element.propertyName ?? element.name)),
      elements.some((element) => !!element.dotDotDotToken), name);
  } else if (name.kind === k.ArrayBindingPattern) checks.push({ node: name, flags: 0, list: true });
}

function throwVisit(mod: ModuleAnalysis, w: ThrowWalk, node: Ast.Node): void {
  const k = mod.kind;
  const { mode, calls, checks, symbol, bigint } = w;
  if (w.throws || isFunctionBoundary(mod, node)) return;
  // Identifiers, literals, keywords, punctuation; types, which do not run.
  if (node.kind <= k.LastToken || (node.kind >= k.FirstTypeNode && node.kind <= k.LastTypeNode)) return;
  switch (node.kind) {
    case k.TypeParameter:
    case k.InterfaceDeclaration:
    case k.TypeAliasDeclaration:
    case k.HeritageClause:
      return;
    case k.CallExpression:
    case k.NewExpression:
    case k.TaggedTemplateExpression:
      if (calls) throwFollow(mod, w, callMayThrow(mod, node as Ast.CallExpression));
      // A hoisted value's calls are signal reads, which do not throw, and the language's conversions (`pureCall`).
      else if (pureCall(mod, node) === 'throws') w.throws = true;
      if (calls && readOfMissing(mod, node)) w.throws = true;
      break;
    case k.PropertyAccessExpression:
      // A hoisted value runs the getters it reads where the query starts, maybe where its code would not
      // run them (a signal's `value` is the signal's state, as in `checkHoist`).
      if (calls || !signalRead(mod, node)) throwFollow(mod, w, accessorMayThrow(mod, node as Ast.PropertyAccessExpression));
      if (calls && readOfMissing(mod, node)) w.throws = true;
      break;
    case k.ElementAccessExpression: {
      throwFollow(mod, w, accessorMayThrow(mod, node as Ast.ElementAccessExpression));
      if (calls && readOfMissing(mod, node)) w.throws = true;
      const index = (node as Ast.ElementAccessExpression).argumentExpression;
      // A key is converted to a string (a symbol is a key as it is).
      checks.push({ node: index, flags: 0, objects: true, declared: mode === 'value' });
      break;
    }
    case k.ComputedPropertyName:
      checks.push({ node: (node as Ast.ComputedPropertyName).expression, flags: 0, objects: true, declared: mode === 'value' });
      break;
    case k.ThrowStatement:
      // Before the value: what an exit runs leaves anyway, and the value is guarded by its condition.
      if (mode === 'before') return;
      w.throws = true;
      return;
    case k.IfStatement: {
      const conditional = node as Ast.IfStatement;
      if (mode === 'before' && !conditional.elseStatement && exitsOf(mod, conditional.thenStatement)) return throwVisit(mod, w, conditional.expression);
      break;
    }
    case k.SpreadElement:
      checks.push({ node: (node as Ast.SpreadElement).expression, flags: 0, list: true, declared: mode === 'value' });
      break;
    case k.SpreadAssignment:
    case k.JsxSpreadAttribute:
      // `{ ...box }` reads each of the object's own properties.
      if (calls) throwFollow(mod, w, propertiesMayThrow(mod, (node as Ast.SpreadAssignment).expression, 'own', true, false));
      break;
    case k.ForOfStatement:
      if ((node as Ast.ForOfStatement).awaitModifier) w.throws = true;
      else checks.push({ node: (node as Ast.ForOfStatement).expression, flags: 0, list: true });
      break;
    case k.VariableDeclarationList:
      // `using`: what it disposes of runs at the end of the block.
      if (node.flags & mod.host.backend.ast.NodeFlags.Using) w.throws = true;
      break;
    case k.VariableDeclaration:
      throwPattern(mod, w, (node as Ast.VariableDeclaration).name, (node as Ast.VariableDeclaration).initializer);
      break;
    case k.Parameter:
      throwPattern(mod, w, (node as Ast.ParameterDeclaration).name, undefined);
      // Its default runs only where a call leaves the argument undefined: walked for that call (`defaultsMayThrow`).
      if (mode === 'body') return throwVisit(mod, w, (node as Ast.ParameterDeclaration).name);
      break;
    case k.BindingElement:
      throwPattern(mod, w, (node as Ast.BindingElement).name, undefined);
      break;
    case k.CatchClause: {
      const variable = (node as Ast.CatchClause).variableDeclaration;
      // What is thrown may be anything.
      if (variable && variable.name.kind !== k.Identifier) w.throws = true;
      break;
    }
    case k.PrefixUnaryExpression:
    case k.PostfixUnaryExpression: {
      const unary = node as Ast.PrefixUnaryExpression;
      // `!x` only tests; `+x` converts a bigint too.
      if (unary.operator === k.PlusToken) throwCoerce(mod, w, unary.operand, symbol | bigint);
      else if (unary.operator !== k.ExclamationToken) throwCoerce(mod, w, unary.operand);
      break;
    }
    case k.TemplateExpression:
      // A tag is handed the values as they are.
      if (node.parent?.kind !== k.TaggedTemplateExpression) {
        for (const span of (node as Ast.TemplateExpression).templateSpans) throwCoerce(mod, w, span.expression);
      }
      break;
    case k.BinaryExpression:
      if (throwBinary(mod, w, node as Ast.BinaryExpression)) return;
      break;
    case k.ArrayLiteralExpression:
    case k.ObjectLiteralExpression:
    case k.PropertyAssignment:
    case k.ShorthandPropertyAssignment:
    case k.ParenthesizedExpression:
    case k.AsExpression:
    case k.SatisfiesExpression:
    case k.TypeAssertionExpression:
    case k.NonNullExpression:
    case k.ExpressionWithTypeArguments:
    case k.TypeOfExpression:
    case k.VoidExpression:
    case k.ConditionalExpression:
    case k.TemplateSpan:
    case k.OmittedExpression:
    case k.MetaProperty:
    case k.ObjectBindingPattern:
    case k.ArrayBindingPattern:
    case k.Block:
    case k.EmptyStatement:
    case k.VariableStatement:
    case k.ExpressionStatement:
    case k.DoStatement:
    case k.WhileStatement:
    case k.ForStatement:
    case k.ForInStatement:
    case k.ContinueStatement:
    case k.BreakStatement:
    case k.ReturnStatement:
    case k.SwitchStatement:
    case k.CaseBlock:
    case k.CaseClause:
    case k.DefaultClause:
    case k.LabeledStatement:
    case k.TryStatement:
    case k.DebuggerStatement:
    case k.EnumDeclaration:
    case k.EnumMember:
    case k.JsxElement:
    case k.JsxSelfClosingElement:
    case k.JsxOpeningElement:
    case k.JsxClosingElement:
    case k.JsxFragment:
    case k.JsxOpeningFragment:
    case k.JsxClosingFragment:
    case k.JsxAttribute:
    case k.JsxAttributes:
    case k.JsxExpression:
    case k.JsxNamespacedName:
    case k.NotEmittedStatement:
    case k.PartiallyEmittedExpression:
      break;
    default:
      w.throws = true;
      return;
  }
  if (!w.throws) node.forEachChild((child) => throwVisit(mod, w, child));
}

/** A binary expression of `codeMayThrow`'s walk: what it converts or checks. True where the walk does not go into it. */
function throwBinary(mod: ModuleAnalysis, w: ThrowWalk, binary: Ast.BinaryExpression): boolean {
  const k = mod.kind;
  const { mode, checks, objects, truthy, ins, symbol, bigint } = w;
  const operator = binary.operatorToken.kind;
  switch (operator) {
    case k.AmpersandAmpersandToken: {
      throwVisit(mod, w, binary.left);
      const proved = [...typeofObjectReferences(mod, binary.left)];
      const present = [...testedReferences(mod, binary.left)];
      for (const ref of proved) objects.set(ref, (objects.get(ref) ?? 0) + 1);
      for (const ref of present) truthy.set(ref, (truthy.get(ref) ?? 0) + 1);
      throwVisit(mod, w, binary.right);
      for (const ref of proved) objects.set(ref, objects.get(ref)! - 1);
      for (const ref of present) truthy.set(ref, truthy.get(ref)! - 1);
      return true;
    }
    case k.BarBarToken:
    case k.QuestionQuestionToken:
    case k.CommaToken:
    case k.EqualsEqualsEqualsToken:
    case k.ExclamationEqualsEqualsToken:
    case k.AmpersandAmpersandEqualsToken:
    case k.BarBarEqualsToken:
    case k.QuestionQuestionEqualsToken:
      break;
    case k.EqualsToken: {
      // `[a, b] = value`, `({ a } = value)`: a pattern.
      const target = skipOuter(mod, binary.left);
      if (target.kind === k.ArrayLiteralExpression) checks.push({ node: binary.right, flags: 0, list: true });
      else if (target.kind === k.ObjectLiteralExpression) {
        if (throwAsserted(mod, w, binary.right)) w.throws = true;
        else checks.push({ node: binary.right, flags: 0, present: true });
        const properties = (target as Ast.ObjectLiteralExpression).properties;
        throwNamed(mod, w, properties.filter((property) => property.kind !== k.SpreadAssignment).map((property) => nameOfProperty(mod, property.name)),
          properties.some((property) => property.kind === k.SpreadAssignment), binary.right);
      }
      break;
    }
    case k.InKeyword: {
      const right = skipOuter(mod, binary.right);
      const ref = right.kind === k.Identifier || right.kind === k.PropertyAccessExpression ? referenceText(mod, right) : undefined;
      ins.push({ node: right, object: !!ref && !!objects.get(ref), truthy: !!ref && !!truthy.get(ref) });
      break;
    }
    case k.EqualsEqualsToken:
    case k.ExclamationEqualsToken: {
      // `x == null` converts nothing: `undefined` the global, not a binding of that name (QA13 #3).
      const nullish = (side: Ast.Node) => {
        const bare = skipOuter(mod, side);
        return bare.kind === k.NullKeyword || isGlobalObject(mod, bare, 'undefined');
      };
      if (!nullish(binary.left) && !nullish(binary.right)) {
        checks.push({ node: binary.left, flags: 0, objects: true, declared: mode === 'value' });
        checks.push({ node: binary.right, flags: 0, objects: true, declared: mode === 'value' });
      }
      break;
    }
    case k.SlashToken:
    case k.PercentToken:
    case k.AsteriskAsteriskToken:
    case k.SlashEqualsToken:
    case k.PercentEqualsToken:
    case k.AsteriskAsteriskEqualsToken: {
      // A bigint literal divisor (`n / 2n`) is not zero, and one as exponent not negative.
      const right = skipOuter(mod, binary.right);
      const literal = right.kind === k.BigIntLiteral;
      // (Zero in any notation: `0n`, `0x0n`, `0b0n`.)
      const zero = literal && BigInt(textOf(mod, right).replaceAll('_', '').slice(0, -1)) === 0n;
      throwCoerce(mod, w, binary.left, literal && !zero ? symbol : bigint | symbol);
      if (!literal) throwCoerce(mod, w, binary.right, bigint | symbol);
      break;
    }
    default:
      if (operator === k.InstanceOfKeyword || !(operator >= k.FirstBinaryOperator && operator <= k.LastBinaryOperator)) {
        w.throws = true;
        return true;
      }
      // Arithmetic, shifts, bitwise operators, comparisons and their assignments.
      throwCoerce(mod, w, binary.left);
      throwCoerce(mod, w, binary.right);
  }
  return false;
}

/** For `codeMayThrow`: whether what the walk left to the operands' types may throw, in one round trip to the checker. */
function throwsByType(mod: ModuleAnalysis, w: ThrowWalk): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const { checks, ins, loose, symbol } = w;
  prefetchTypes(mod, [...checks.filter(({ declared }) => !declared).map(({ node }) => node), ...ins.map(({ node }) => node)]);
  const membersOf = (types: readonly Sync.Type[]) =>
    types.flatMap((type) => (type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]))
      // A type parameter is what it is constrained to.
      .map((type) => (type.flags & TypeFlags.TypeParameter ? mod.checker.getBaseConstraintOfType(type) ?? type : type));
  const primitive = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BigIntLike | TypeFlags.BooleanLike | TypeFlags.EnumLike | symbol | TypeFlags.Index;
  const object = (member: Sync.Type) =>
    member.flags & TypeFlags.Intersection
      ? !(member as Sync.UnionOrIntersectionType).getTypes().some((part) => !!(part.flags & primitive))
      : !!(member.flags & (TypeFlags.Object | TypeFlags.NonPrimitive));
  const nullish = TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void;
  const iterable = (member: Sync.Type) =>
    !!(member.flags & TypeFlags.StringLike) || mod.facts.isList(member) || quietIterable(mod, member);
  if (ins.some(({ node, object: proved, truthy: present }) => {
    const types = declaredTypes(mod, node);
    if (!types) return true;
    return membersOf(types).some((member) => {
      if (member.flags & (TypeFlags.Object | TypeFlags.NonPrimitive | TypeFlags.Intersection)) return false;
      // `typeof x === 'object'` holds for null too: that takes `x` being truthy.
      if (member.flags & (TypeFlags.Null | loose | TypeFlags.Undefined | TypeFlags.Void)) return !(proved && present);
      return !proved;
    });
  })) return true;
  return checks.some(({ node, flags, objects: converts, list, present, declared }) => {
    const types = declared ? declaredTypes(mod, node) : [typeAt(mod, node)];
    if (!types) return true;
    return membersOf(types).some((member) => {
      if (member.flags & loose) return true;
      if (list) return !iterable(member);
      if (present) return !!(member.flags & nullish);
      return !!(member.flags & flags) || (!!converts && object(member));
    });
  });
}

/** For `codeMayThrow`: a library's iterable whose iterator does not throw (`Set`, `Map`, what their methods return). */
function quietIterable(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const symbol = type.getSymbol();
  return !!symbol && QUIET_ITERABLES.has(symbol.name) && libraryType(mod, symbol);
}

/**
 * For `callMayThrow`: the functions, with their code, a call whose callee is a value may run (see `valueCallees`; a
 * name bound to a value: a parameter, a `let`, a binding of a pattern, a `const` of an expression), `unknown` where
 * the compiler cannot follow the value to each. Undefined where the callee names its function.
 */
function valueCandidates(mod: ModuleAnalysis, call: Ast.CallExpression): readonly FnNode[] | 'unknown' | undefined {
  const k = mod.kind;
  const bodies = (fns: readonly FnNode[]) => fns.map((fn) => implementationOf(mod, fn) ?? fn);
  const valued = valueCallees(mod, call);
  if (valued) return valued.unknown ? 'unknown' : bodies(valued.fns);
  const callee = skipOuter(mod, call.expression);
  if (callee.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, callee);
  if (!declaration || isFnNode(mod, declaration) || declaration.kind === k.ImportSpecifier || declaration.kind === k.ImportClause) return undefined;
  if (!mayBeProjectFunction(mod, callee)) return undefined;
  const found = functionsCalled(mod, callee);
  return found.unknown || found.params.length ? 'unknown' : bodies(found.fns);
}

/**
 * Whether a call may throw: an assertion function (`asserts x`); a function of the project that throws, directly or
 * through what it calls (each function a value may be, see `valueCandidates`); a function declared without code (a
 * library's, `declare function`, a method of an interface, a function type), except the few of the language that
 * cannot (see `quietLibraryCall`); a callee whose signature the checker does not know (typed any). The generated
 * schema module's functions are taken as declared.
 */
function callMayThrow(mod: ModuleAnalysis, call: Ast.CallExpression): Throwing {
  const k = mod.kind;
  const key = keyOf(call);
  const known = mod.throwingCalls.get(key);
  if (known !== undefined) return known ? THROWS : QUIET;
  const signature = signatureOf(mod, call);
  const handle = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
  const declaration = handle?.resolve() as Ast.SignatureDeclaration | undefined;
  // (A tagged template comes here too: it has a `tag`, not an `expression`.)
  const superCall = call.kind === k.CallExpression && skipOuter(mod, call.expression).kind === k.SuperKeyword;
  let out: Throwing = QUIET;
  // `asserts x`, `asserts x is T`: it throws where `x` does not hold.
  const predicate = declaration?.type;
  if (predicate?.kind === k.TypePredicate && (predicate as Ast.TypePredicateNode).assertsModifier) out = THROWS;
  else if (!declaration || !handle) out = superCall ? QUIET : THROWS;
  else if (handle.path === mod.host.generatedPath) out = QUIET;
  else if (call.kind === k.CallExpression && libraryHook(mod, call)) out = hookMayThrow(mod, call, libraryHook(mod, call)!);
  else if (isExternalPath(handle.path)) out = quietLibraryCall(mod, call, declaration) ? QUIET : THROWS;
  else {
    // A value that may be any of several functions (`run(n)` of `run = flag ? quiet : check`, a parameter, a `let`
    // written elsewhere): each of them, not the one the checker names; one the compiler cannot follow may throw.
    const values = call.kind === k.CallExpression ? valueCandidates(mod, call) : undefined;
    // Declared without code (`declare function`, `declare class`, a method of an interface, a function type): anything.
    const fn = isFnNode(mod, declaration) ? implementationOf(mod, declaration) : declaration.kind === k.Constructor ? declaration as Ast.SignatureDeclaration : undefined;
    const fns = values === 'unknown' ? undefined : values ?? [fn];
    if (!fns || fns.some((each) => !(each as FnNode | undefined)?.body)) out = THROWS;
    else {
      let low = Infinity;
      for (const each of fns as readonly Ast.SignatureDeclaration[]) {
        for (const found of [bodyMayThrow(mod, (each as FnNode).body!), defaultsMayThrow(mod, call, each)]) {
          if (found.throws) {
            low = Infinity;
            out = THROWS;
            break;
          }
          low = Math.min(low, found.low);
        }
        if (out.throws) break;
      }
      if (!out.throws) out = low === Infinity ? QUIET : { throws: false, low };
    }
  }
  // `new X()` and `super()` run the initializers of the fields as well.
  if (!out.throws && (call.kind as Ast.SyntaxKind) === k.NewExpression) out = lower(out, fieldsMayThrow(mod, classesOf(mod, call.expression)));
  else if (!out.throws && superCall) out = lower(out, fieldsMayThrow(mod, baseClassesOf(mod, call)));
  // (Not kept while it waits on a walk that has not ended.)
  if (out.low === Infinity) mod.throwingCalls.set(key, out.throws);
  return out;
}

/** Both answers in one: it throws where one does, and waits on the lowest walk either waits on. */
const lower = (one: Throwing, other: Throwing): Throwing => (one.throws || other.throws ? THROWS : { throws: false, low: Math.min(one.low, other.low) });

/** For `callMayThrow`: whether a field initializer of these classes (one and those it extends, `classesOf`) may throw. */
function fieldsMayThrow(mod: ModuleAnalysis, classes: readonly Ast.ClassLikeDeclaration[]): Throwing {
  const k = mod.kind;
  let out: Throwing = QUIET;
  for (const member of classes.flatMap((made) => [...made.members])) {
    const field = member as Ast.PropertyDeclaration;
    // A static field runs once, where the class is declared.
    if (member.kind !== k.PropertyDeclaration || !field.initializer || field.modifiers?.some((modifier) => modifier.kind === k.StaticKeyword)) continue;
    out = lower(out, bodyMayThrow(mod, field.initializer));
    if (out.throws) break;
  }
  return out;
}

/**
 * For `callMayThrow`: which of React's or Preact's own hooks that do not suspend a call is (`HOOKS_THAT_DO_NOT_THROW`),
 * imported from the library (`import { useMemo } from 'react'`, `React.useMemo` of `import * as React`), not by its name
 * alone: a project's hook of that name is followed as any function is. `use()` is not one. By this file's import.
 */
export function libraryHook(mod: ModuleAnalysis, call: Ast.CallExpression): string | undefined {
  const k = mod.kind;
  const callee = skipOuter(mod, call.expression);
  let local: Ast.Node;
  let name: string;
  if (callee.kind === k.Identifier) [local, name] = [callee, (callee as Ast.Identifier).text];
  else if (callee.kind === k.PropertyAccessExpression && (callee as Ast.PropertyAccessExpression).expression.kind === k.Identifier) {
    [local, name] = [(callee as Ast.PropertyAccessExpression).expression, (callee as Ast.PropertyAccessExpression).name.text];
  } else return undefined;
  const symbol = symbolAt(mod, local);
  if (!symbol || !(symbol.flags & mod.host.backend.sync.SymbolFlags.Alias)) return undefined;
  const handle = symbol.declarations[0];
  if (!handle || handle.path !== mod.sourceFile.path) return undefined;
  let node: Ast.Node | undefined = handle.resolve();
  if (node?.kind === k.ImportSpecifier) {
    if (local !== callee) return undefined;
    const specifier = node as Ast.ImportSpecifier;
    name = (specifier.propertyName ?? specifier.name).text;
  } else if (node?.kind === k.NamespaceImport || node?.kind === k.ImportClause) {
    if (local === callee) return undefined;
  } else return undefined;
  while (node && node.kind !== k.ImportDeclaration) node = node.parent;
  const from = node && skipOuter(mod, (node as Ast.ImportDeclaration).moduleSpecifier);
  if (!from || from.kind !== k.StringLiteral || !HOOK_MODULES.has((from as Ast.StringLiteral).text)) return undefined;
  return HOOKS_THAT_DO_NOT_THROW.has(name) ? name : undefined;
}

/**
 * For `callMayThrow`: a library hook that does not suspend throws only outside a render, where the program is broken
 * either way (SOUNDNESS.md). What it runs during the call is walked as a call: `useMemo`'s function, `useState`'s
 * initializer (a function it is given), `useReducer`'s `init`, `useSyncExternalStore`'s snapshots. Its arguments are
 * walked where they are written.
 */
function hookMayThrow(mod: ModuleAnalysis, call: Ast.CallExpression, hook: string): Throwing {
  const runs = hook === 'useMemo' || hook === 'useState' ? [0] : hook === 'useReducer' ? [2] : hook === 'useSyncExternalStore' ? [1, 2] : [];
  let low = Infinity;
  for (const index of runs) {
    const argument = call.arguments[index] && skipOuter(mod, call.arguments[index]);
    if (!argument) continue;
    // `useState(1)`: a value, not run. One whose type may be a function is.
    if (hook === 'useState' && !isFunctionLiteral(mod, argument) && !mod.facts.callSignaturesOf(typeAt(mod, argument)).length) continue;
    const fns = isFunctionLiteral(mod, argument) ? { fns: [argument as FnNode], unknown: false, params: [] } : functionsCalled(mod, argument);
    if (fns.unknown || fns.params.length) return THROWS;
    for (const fn of fns.fns) {
      const body = (implementationOf(mod, fn) ?? fn).body;
      if (!body) return THROWS;
      const found = bodyMayThrow(mod, body);
      if (found.throws) return THROWS;
      low = Math.min(low, found.low);
    }
    if (!fns.fns.length) return THROWS;
  }
  return low === Infinity ? QUIET : { throws: false, low };
}

/**
 * For `callMayThrow`: the defaults of a function's parameters that this call runs, those whose argument it leaves out
 * or may pass undefined by its type (`first(2, seed)` with `seed: string` runs none; a spread before it may leave any
 * out). A tag's arguments are its strings, then each substitution. (QA13 #5)
 */
function defaultsMayThrow(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression | Ast.TaggedTemplateExpression, fn: Ast.SignatureDeclaration): Throwing {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  const defaults = fn.parameters.flatMap((parameter, index) => (parameter.initializer ? [{ initializer: parameter.initializer, index }] : []));
  if (!defaults.length) return QUIET;
  const args: readonly Ast.Node[] = call.kind === k.TaggedTemplateExpression ? writtenArguments(mod, call as Ast.TaggedTemplateExpression)
    : (call as Ast.CallExpression).arguments ?? [];
  const spread = args.findIndex((argument) => argument.kind === k.SpreadElement);
  const undefinedFlags = TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter |
    TypeFlags.IndexedAccess | TypeFlags.Conditional;
  const run = defaults.filter(({ index }) => {
    if (spread >= 0 && spread <= index) return true;
    const argument = args[index];
    if (!argument || argument.kind === k.OmittedExpression) return true;
    // A string of a tag's is there.
    if (call.kind === k.TaggedTemplateExpression && index === 0) return false;
    const type = typeAt(mod, argument);
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => !!(member.flags & undefinedFlags));
  });
  if (!run.length) return QUIET;
  const roots = run.map(({ initializer }) => initializer);
  prefetchMembers(mod, roots);
  return codeMayThrow(mod, roots, 'body');
}

// What is checked once the walk is done, by the operand's type, in one round trip to the checker.
type Check = { node: Ast.Node; flags: number; objects?: boolean; list?: boolean; present?: boolean; declared?: boolean };

/** What one walk of `codeMayThrow` has found, and what it checks by type once it is done. */
class ThrowWalk {
  readonly mode: 'before' | 'body' | 'value';
  readonly calls: boolean;
  readonly loose: number;
  readonly symbol: number;
  readonly bigint: number;
  readonly checks: Check[] = [];
  // `in` needs an object on its right: what `typeof x === 'object'` (and `x &&`) to its left proved.
  readonly objects = new Map<string, number>();
  readonly truthy = new Map<string, number>();
  readonly ins: { node: Ast.Node; object: boolean; truthy: boolean }[] = [];
  throws = false;
  low = Infinity;

  constructor(mode: 'before' | 'body' | 'value', TypeFlags: typeof Sync.TypeFlags) {
    this.mode = mode;
    this.calls = mode !== 'value';
    this.loose = TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.IndexedAccess | TypeFlags.Conditional;
    this.symbol = TypeFlags.ESSymbol | TypeFlags.UniqueESSymbol;
    this.bigint = TypeFlags.BigInt | TypeFlags.BigIntLiteral;
  }
}
