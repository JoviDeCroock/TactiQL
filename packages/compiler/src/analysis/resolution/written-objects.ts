/**
 * Objects and lists the code writes: each member is what was put there, a copy has the members of what is copied, and
 * an object of plain values annotated with a schema type is the app's own.
 */
import { type ComputedMember, type FnNode, type ParamPath, type Target, type Value } from '../analysis-types.ts';
import { dedupeTargets, lazyValue } from '../analyze-functions.ts';
import { MOCK_FILE, MOCK_MODULE } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { same } from '../../shared/node-keys.ts';
import { tactiqlPackageOf } from '../../shared/own-packages.ts';
import { type Lazy } from '../../checker/text-reads.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { resolve, union } from './traced-values.ts';
import { spreadOver } from './spread-members.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { computedNames } from '../places/passed-arguments.ts';
import { returnedExpressions } from '../spreads/returned-items.ts';
import { withWritten } from './object-members.ts';
import { calleeMember, isFnNode, isFunctionLiteral, skipOuter, textOf } from '../syntax-helpers.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { isEmptyArray } from '../contexts/context-readers.ts';
import { declarationOf, typeAt } from '../checker-access.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { isAssignment, isConstName } from '../bindings/assignments.ts';
import { isEmptyContainer } from '../bindings/container-puts.ts';
import { fillsOf } from '../bindings/list-fills.ts';
import { shortText } from '../provenance.ts';
import { returnsOf } from './lost-reads.ts';
import { isDeclarationName } from '../owners/comparators.ts';
import { branchName } from '../returns/consumers.ts';
import { calleeTarget } from '../returns/settled-bindings.ts';
import { fromSignals } from '../queries-as-signals.ts';
import { calleeFunction, functionFromExpression } from '../spreads/actions.ts';
import { indexHolds, typeHolds } from '../returns/summaries.ts';

/**
 * A plain object literal. Reads of its properties resolve to what they are written
 * as (`const view = { todo }; view.todo.text`); schema objects spread into it
 * (`{ ...todo, extra }`) are its targets, so other reads select on them.
 */
export function resolveObjectLiteral(mod: ModuleAnalysis, literal: Ast.ObjectLiteralExpression): Value {
  const k = mod.kind;
  const members = new Map<string, Ast.Node[]>();
  const lazy = new Map<string, Lazy<Value>>();
  // Each object spread, with the fields written after it.
  const spreads: { targets: readonly Target[]; from: Ast.Node; over: Set<string> }[] = [];
  let param: ParamPath | undefined;
  // (See `Value.after`.)
  let after: Set<string> | undefined;
  let open = false;
  const computed: ComputedMember[] = [];
  for (const property of literal.properties) {
    if (property.kind === k.SpreadAssignment) {
      const spread = resolve(mod, (property as Ast.SpreadAssignment).expression);
      if (spread.targets.length) spreads.push({ targets: spread.targets, from: (property as Ast.SpreadAssignment).expression, over: new Set() });
      computed.push(...(spread.computed ?? []));
      spreadOver(mod, { members, lazy }, (property as Ast.SpreadAssignment).expression, spread);
      if (spread.param && !param) {
        param = spread.param;
        after = new Set(spread.after);
      }
      else if (spread.param) open = true;
      // A spread of an object that can hold no schema data (`{ ...readFilters(url) }`) adds none.
      else if (!spread.members && !spread.targets.length) open ||= !!spread.why || spreadMayHold(mod, (property as Ast.SpreadAssignment).expression);
      else open ||= !!spread.open;
      continue;
    }
    const key = (property as Ast.PropertyAssignment).name;
    const name = nameOfProperty(mod, key);
    if (name === undefined) {
      if (key?.kind !== k.ComputedPropertyName || property.kind !== k.PropertyAssignment) {
        open = true;
        continue;
      }
      // `{ [key]: todo }`: a key the checker knows (`const key = 'a'`, `[-2]`) names the
      // property; one of several names may be any of them.
      const expression = (key as Ast.ComputedPropertyName).expression;
      const initializer = (property as Ast.PropertyAssignment).initializer;
      const names = computedNames(mod, expression);
      if (names?.length === 1) {
        lazy.delete(names[0]!);
        members.set(names[0]!, [initializer]);
      } else computed.push({ key: expression, get: lazyValue(() => union(mod, [initializer])) });
      continue;
    }
    lazy.delete(name);
    if (property.kind !== k.GetAccessor && property.kind !== k.SetAccessor) {
      for (const { over } of spreads) over.add(name);
      after?.add(name);
    }
    if (property.kind === k.PropertyAssignment) members.set(name, [(property as Ast.PropertyAssignment).initializer]);
    else if (property.kind === k.ShorthandPropertyAssignment) members.set(name, [(property as Ast.ShorthandPropertyAssignment).name]);
    else {
      // A getter gives what it returns (`{ ...todo, get author() { return other.author; } }`); a method is code, not data.
      const returned = property.kind === k.GetAccessor ? returnedExpressions(mod, property as Ast.GetAccessorDeclaration) : undefined;
      if (returned) members.set(name, returned);
      else members.delete(name);
    }
  }
  const targets = spreads.flatMap((spread) => writtenOver(mod, spread.targets, spread.from, spread.over));
  return {
    targets: withWritten(mod, dedupeTargets(targets), members, lazy, computed), members, param, after, open, lazy: lazy.size ? lazy : undefined,
    computed: computed.length ? computed : undefined,
  };
}

/**
 * The targets of an object spread into another, where fields are written after it (see `Target.over`). Only fields of the
 * data itself, not of what a list or a record of it holds (`{ ...byId, status }`): its items have the same targets.
 */
export function writtenOver(mod: ModuleAnalysis, targets: readonly Target[], spread: Ast.Node, after: ReadonlySet<string>): readonly Target[] {
  const names = [...after].filter((name) => mod.schema.isFieldName(name));
  if (!names.length || !targets.length) return targets;
  const type = withoutNullish(mod, typeAt(mod, spread));
  if (mod.facts.isList(type)) return targets;
  const own = names.filter((name) => mod.facts.propertySymbol(type, name)?.declarations.some((handle) => handle.path === mod.host.generatedPath));
  return own.length ? targets.map((target) => ({ ...target, over: new Set([...target.over ?? [], ...own]) })) : targets;
}

/**
 * Whether a value provably did not come from a query: an object or array literal
 * whose parts that are typed as schema data are such values too, a `const` holding
 * one, or what `mock()` of `@tactiql/runtime/testing` returns. Passed where a fragment
 * is expected, it selects nothing. With `kept`, a `const` counts only where no module
 * puts anything into it (`listWriter`).
 */
export function madeHere(mod: ModuleAnalysis, expression: Ast.Node, depth = 0, kept = false): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (depth > 8) return false;
  const part = (value: Ast.Node) => !carriedAt(mod, value).length || madeHere(mod, value, depth + 1, kept);
  // `Array<Todo>()`, `new Array<Todo>()`: an empty list, as `[] as Todo[]` is.
  if ((node.kind === k.CallExpression || node.kind === k.NewExpression) && isEmptyArray(mod, node)) return true;
  switch (node.kind) {
    case k.NullKeyword:
      return true;
    case k.Identifier: {
      if ((node as Ast.Identifier).text === 'undefined') return true;
      const declaration = declarationOf(mod, node);
      if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== mod.file) return false;
      const variable = declaration as Ast.VariableDeclaration;
      if (!variable.initializer || !isConstName(mod, variable.name)) return false;
      if (kept && mod.host.listWriter(variable)) return false;
      // A collection made empty that nothing is put into or handed on from (`new Map<string, Todo[]>()`, copied by `new Map(empty)`).
      const initializer = skipOuter(mod, variable.initializer);
      if (initializer.kind === k.NewExpression && isEmptyContainer(mod, initializer) && variable.name.kind === k.Identifier) {
        return fillsOf(mod, variable.name as Ast.Identifier, (variable.name as Ast.Identifier).text, undefined, true) === undefined;
      }
      return madeHere(mod, variable.initializer, depth + 1, kept);
    }
    case k.ArrayLiteralExpression:
      return (node as Ast.ArrayLiteralExpression).elements.every((element) =>
        element.kind === k.SpreadElement ? madeHere(mod, (element as Ast.SpreadElement).expression, depth + 1, kept) : part(element));
    case k.ObjectLiteralExpression:
      return (node as Ast.ObjectLiteralExpression).properties.every((property) => {
        if (property.kind === k.SpreadAssignment) return madeHere(mod, (property as Ast.SpreadAssignment).expression, depth + 1, kept);
        if (property.kind === k.PropertyAssignment) return part((property as Ast.PropertyAssignment).initializer);
        if (property.kind === k.ShorthandPropertyAssignment) return part((property as Ast.ShorthandPropertyAssignment).name);
        return true; // methods and accessors: code
      });
    case k.CallExpression: {
      // A fixture in a signal, for a component that takes the signal of its data.
      const held = signalHeld(mod, node);
      return held ? madeHere(mod, held, depth + 1, kept) : isMockValue(mod, node, depth);
    }
    case k.ConditionalExpression: {
      const conditional = node as Ast.ConditionalExpression;
      return madeHere(mod, conditional.whenTrue, depth + 1, kept) && madeHere(mod, conditional.whenFalse, depth + 1, kept);
    }
  }
  return isFunctionLiteral(mod, node);
}

/**
 * An object the code writes of plain values and annotates with a schema type (`const start: PageInfo = { __typename:
 * 'PageInfo', hasNextPage: true }`, or `make(3)` of a function of this module that returns only such objects): it holds no
 * data of a query, so nothing is fetched for what is read of it. True when the receiver is one: each value of the object is
 * a string, number, boolean, null or undefined, and the const that holds it is only read by member (`start.endCursor`), so
 * nothing hands it on or writes data into it. A reason when it is such an object but that is not so, for the message;
 * undefined for any other value.
 */
export function ownObject(mod: ModuleAnalysis, receiver: Ast.Node): true | string | undefined {
  const k = mod.kind;
  const parens = (node: Ast.Node): Ast.Node => {
    while (node.kind === k.ParenthesizedExpression) node = (node as Ast.ParenthesizedExpression).expression;
    return node;
  };
  const { TypeFlags } = mod.host.backend.sync;
  const flags = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.EnumLike |
    TypeFlags.Null | TypeFlags.Undefined;
  /** Why an object literal is not one of plain values; undefined when it is. */
  const plain = (object: Ast.ObjectLiteralExpression): string | undefined => {
    for (const property of object.properties) {
      const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
      if (!value) return `it has \`${shortText(mod, property)}\`, which is no plain value`;
      const type = typeAt(mod, value);
      const parts = type.flags & TypeFlags.Union ? (type as Sync.UnionType).getTypes() : [type];
      if (!parts.every((part) => part.flags & flags)) return `\`${shortText(mod, property)}\` is no string, number or boolean`;
    }
    return undefined;
  };
  /** `make(3)`: a function of this module, with a declared return type, that returns objects written in its returns. */
  const made = (call: Ast.Node): { fn: FnNode; why: string | undefined } | undefined => {
    if (call.kind !== k.CallExpression || (call as Ast.CallExpression).arguments.some((argument) => argument.kind === k.SpreadElement)) return undefined;
    const callee = parens((call as Ast.CallExpression).expression);
    const declaration = callee.kind === k.Identifier ? declarationOf(mod, callee) : undefined;
    if (!declaration || declaration.getSourceFile().fileName !== mod.file) return undefined;
    const initializer = declaration.kind === k.VariableDeclaration && isConstName(mod, (declaration as Ast.VariableDeclaration).name)
      ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    const fn = declaration.kind === k.FunctionDeclaration ? declaration as FnNode
      : initializer && isFunctionLiteral(mod, parens(initializer)) ? parens(initializer) as FnNode : undefined;
    if (!fn?.type || !fn.body || (fn as Ast.FunctionDeclaration).asteriskToken ||
      fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword)) return undefined;
    const returns = returnsOf(mod, fn).map(parens);
    if (!returns.length || returns.some((returned) => returned.kind !== k.ObjectLiteralExpression)) return undefined;
    return { fn, why: returns.map((returned) => plain(returned as Ast.ObjectLiteralExpression)).find((why) => why !== undefined) };
  };
  const node = parens(receiver);
  const direct = made(node);
  if (direct) {
    return direct.why === undefined ? true : `"${shortText(mod, node)}" returns an object it writes, annotated as ${textOf(mod, direct.fn.type!)}, ` +
      `but ${direct.why}, so it may hold data of a query. Drop the return type of "${textOf(mod, (node as Ast.CallExpression).expression)}": ` +
      'an object of the code\'s own is followed through each value written in it';
  }
  if (node.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== mod.file) return undefined;
  const variable = declaration as Ast.VariableDeclaration;
  if (variable.name.kind !== k.Identifier || !variable.initializer) return undefined;
  const initializer = parens(variable.initializer);
  const call = initializer.kind === k.ObjectLiteralExpression ? undefined : made(initializer);
  if (!call && !(initializer.kind === k.ObjectLiteralExpression && variable.type)) return undefined;
  const name = (variable.name as Ast.Identifier).text;
  const what = call ? `what "${shortText(mod, initializer)}" returns, annotated as ${textOf(mod, call.fn.type!)}` : `annotated as ${textOf(mod, variable.type!)}`;
  const drop = call ? `Drop the return type of "${textOf(mod, (initializer as Ast.CallExpression).expression)}"` : 'Drop the annotation';
  const refuse = (why: string) => `"${name}" is an object this code writes, ${what}, but ${why}, so it may hold data of a query. ${drop}: ` +
    'an object of the code\'s own is followed through each value written in it';
  if (!isConstName(mod, variable.name)) return refuse('it is not a const');
  const why = call ? call.why : plain(initializer as Ast.ObjectLiteralExpression);
  if (why) return refuse(why);
  // Only read by member (`start.endCursor`), so nothing hands it on or writes into it. (By name: a use of the name in an inner
  // scope that declares it again is taken for a use of it, which refuses more, never less.)
  let scope: Ast.Node | undefined = variable.parent;
  while (scope && scope.kind !== k.Block && scope.kind !== k.SourceFile && !isFnNode(mod, scope)) scope = scope.parent;
  let use: Ast.Node | undefined;
  const visit = (child: Ast.Node): void => {
    if (use) return;
    if (child.kind === k.Identifier && (child as Ast.Identifier).text === name && !same(child, variable.name) && !isDeclarationName(mod, child)) {
      const access = child.parent;
      const read = access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, child);
      const written = read && !!access.parent && ((isAssignment(mod, access.parent) && same(access.parent.left, access)) ||
        access.parent.kind === k.PrefixUnaryExpression || access.parent.kind === k.PostfixUnaryExpression || access.parent.kind === k.DeleteExpression);
      if (!read || written) use = written ? access! : child;
      return;
    }
    child.forEachChild(visit);
  };
  scope?.forEachChild(visit);
  if (!use) return true;
  const at = use.parent ?? use;
  return refuse(`it is ${use.kind === k.PropertyAccessExpression ? 'written' : 'handed on'} at ${mod.host.position(use)} (\`${shortText(mod, at)}\`)`);
}

/** What `signal(x)` of `@preact/signals` holds: `x`, directly or through a `const` of this module. */
export function signalHeld(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): Ast.Node | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (node.kind === k.Identifier && depth < 8) {
    const declaration = declarationOf(mod, node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== mod.file) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    return variable.initializer && isConstName(mod, variable.name) ? signalHeld(mod, variable.initializer, depth + 1) : undefined;
  }
  if (node.kind !== k.CallExpression) return undefined;
  const call = node as Ast.CallExpression;
  if (branchName(mod, call.expression) !== 'signal' || call.arguments.length !== 1) return undefined;
  const target = calleeTarget(mod, call.expression, 'literal');
  return target?.symbol && fromSignals(mod, target.symbol) ? call.arguments[0] : undefined;
}

/**
 * What `mock()` returned: the call, or a `const` of this module holding it, a list of
 * them (also spread), or what a function of the project that returns only such values
 * returns (a test's helper, `makeTodo('x')`), also for each item (`Array.from({ length: 2 }, () => makeTodo())`).
 */
export function isMockValue(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, expression.kind === k.SpreadElement ? (expression as Ast.SpreadElement).expression : expression);
  if (node.kind === k.CallExpression) {
    const held = signalHeld(mod, node);
    if (held) return isMockValue(mod, held, depth + 1);
    if (isMock(mod, node as Ast.CallExpression)) return true;
    if (depth > 6) return false;
    const call = node as Ast.CallExpression;
    const returnsMocks = (fn: FnNode | undefined) => {
      const returns = fn && fn.body ? returnsOf(mod, fn) : [];
      return returns.length > 0 && returns.every((returned) => isMockValue(mod, returned, depth + 1));
    };
    // Made for each item: `Array.from(…, (_, i) => makeTodo())`, `ids.map((id) => mock<Todo>({ id }))`.
    const member = calleeMember(mod, call.expression);
    if (member && (member.name === 'map' || member.name === 'flatMap' || (member.name === 'from' && textOf(mod, member.receiver) === 'Array'))) {
      const callback = call.arguments[member.name === 'from' ? 1 : 0];
      return !!callback && returnsMocks(functionFromExpression(mod, callback));
    }
    const fn = calleeFunction(mod, call);
    return !!fn && !isExternalPath(fn.getSourceFile().fileName) && returnsMocks(fn);
  }
  if (node.kind === k.ConditionalExpression) {
    const conditional = node as Ast.ConditionalExpression;
    return isMockValue(mod, conditional.whenTrue, depth + 1) && isMockValue(mod, conditional.whenFalse, depth + 1);
  }
  if (node.kind === k.NullKeyword || (node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined')) return true;
  // (A list of none is one the code may fill: not a fixture.)
  if (node.kind === k.ArrayLiteralExpression) {
    return (node as Ast.ArrayLiteralExpression).elements.length > 0 && (node as Ast.ArrayLiteralExpression).elements.every((element) =>
      isMockValue(mod, element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, depth + 1));
  }
  if (node.kind !== k.Identifier || depth > 8) return false;
  const declaration = declarationOf(mod, node);
  if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== mod.file) return false;
  const variable = declaration as Ast.VariableDeclaration;
  return !!variable.initializer && isConstName(mod, variable.name) && isMockValue(mod, variable.initializer, depth + 1);
}

/** A call of `mock()` from `@tactiql/runtime/testing`, recognised by the module that declares it. */
export function isMock(mod: ModuleAnalysis, call: Ast.CallExpression, name = 'mock'): boolean {
  const target = calleeTarget(mod, call.expression);
  if (!target?.symbol || target.symbol.name !== name) return false;
  return target.symbol.declarations.some((declaration) => (tactiqlPackageOf(declaration.path) === '@tactiql/runtime' && MOCK_FILE.test(declaration.path)) ||
    declaredInModule(mod, declaration, MOCK_MODULE));
}

/** Whether a declaration is inside `declare module '<name>'` with a name `pattern` matches. */
function declaredInModule(mod: ModuleAnalysis, handle: Sync.Symbol['declarations'][number], pattern: RegExp): boolean {
  const k = mod.kind;
  for (let node: Ast.Node | undefined = handle.resolve(); node; node = node.parent) {
    if (node.kind !== k.ModuleDeclaration) continue;
    const name = (node as Ast.ModuleDeclaration).name;
    if (name.kind === k.StringLiteral && pattern.test((name as Ast.StringLiteral).text)) return true;
  }
  return false;
}

/** Whether what a spread copies may hold schema data, by its type: loosely typed values may hold anything. */
function spreadMayHold(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const type = typeAt(mod, expression);
  if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.IndexedAccess | TypeFlags.Conditional)) return true;
  return carriedAt(mod, expression).length > 0 || typeHolds(mod, type) || indexHolds(mod, mod.checker.getNonNullableType(type));
}

