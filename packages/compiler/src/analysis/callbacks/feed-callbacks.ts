/**
 * The pages, lists and components a callback reads from that its component is handed by another (`feedsPassed`,
 * `callbacksPassed`): what an event handler reads of a feed belongs to the query that feed is of.
 */
import type { Passed } from '../analysis-results.ts';
import type { CallLike, FnNode } from '../analysis-types.ts';
import { mergeFeedOrigins } from '../analyze-functions.ts';
import { CYCLE } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { START_PAGES } from '../../schema/codegen.ts';
import type { FeedOrigin } from '../../ir.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isCallLike, isFnNode, isFunctionLiteral, skipOuter, textOf } from '../syntax-helpers.ts';
import { resolve } from '../resolution/traced-values.ts';
import { declarationOf } from '../checker-access.ts';
import { isConstName } from '../bindings/assignments.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { contextReadAt, providerNamed } from '../contexts/context-shapes.ts';
import { contextBinding } from '../ambient-values.ts';
import { calleeFunction } from '../spreads/actions.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { generatedEntry } from '../operations/executor-calls.ts';
import { definitionUse } from '../operations/definition-operations.ts';
import { prepare } from '../module/drive.ts';
import { jsxAttributes, jsxChildren } from '../spreads/held-values.ts';
import { hookName } from '../returns/settled-bindings.ts';
import { functionsAlong } from './parameter-paths.ts';
import { typedAnyValue } from './passed-through.ts';
import { argumentsAt } from './bound-callbacks.ts';

/**
 * Where the feed an expression holds comes from: the `startPages()` calls it is what was
 * returned by (through variables and hooks, as its reads are followed), or the parameter
 * of the function it is in that it is handed in as (`{ feed }: { feed: Feed }`, `props.feed`),
 * which the compiler follows through the function's callers once the project is linked.
 */
export function feedOriginOf(mod: ModuleAnalysis, node: Ast.Node): FeedOrigin {
  const expression = skipOuter(mod, node);
  const calls = feedCalls(mod, expression, 0);
  if (calls?.length) return { pages: calls.map((call) => ({ file: call.getSourceFile().fileName, start: call.getStart(call.getSourceFile()) })), params: [] };
  const value = resolve(mod, expression);
  if (value !== CYCLE && value.feed) return { pages: [{ file: value.feed.file, start: value.feed.start }], params: [] };
  const param = parameterPathOf(mod, expression);
  if (param) return { pages: [], params: [param] };
  const contexts = contextPathsOf(mod, expression, [], 0);
  return contexts ? { pages: [], params: [], contexts } : { pages: [], params: [], lost: textOf(mod, heldIn(mod, expression)) };
}

/**
 * The contexts a value is read from and the member path into each one's value:
 * `useContext(FeedContext)!` (`[]`), `useContext(ListContext).feed` or `const { feed } =
 * useContext(ListContext)` (`['feed']`), through `const`s and a hook of the project that
 * returns such a read (`useFeedContext()`). Undefined when any way the value may come
 * leads elsewhere.
 */
function contextPathsOf(mod: ModuleAnalysis, expression: Ast.Node, after: readonly string[], depth: number):
    { declaration: Ast.VariableDeclaration; path: readonly string[] }[] | undefined {
  const k = mod.kind;
  if (depth > 8) return undefined;
  const names: string[] = [];
  let node = skipOuter(mod, expression);
  while (node.kind === k.PropertyAccessExpression) {
    names.unshift((node as Ast.PropertyAccessExpression).name.text);
    node = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
  }
  const path = [...names, ...after];
  if (node.kind === k.Identifier) {
    const declaration = declarationOf(mod, node);
    if (declaration?.kind === k.VariableDeclaration) {
      const variable = declaration as Ast.VariableDeclaration;
      return variable.name.kind === k.Identifier && variable.initializer && isConstName(mod, variable.name)
        ? contextPathsOf(mod, variable.initializer, path, depth + 1) : undefined;
    }
    // `const { feed } = useContext(ListContext)!`
    if (declaration?.kind !== k.BindingElement) return undefined;
    const element = declaration as Ast.BindingElement;
    const pattern = element.parent;
    const name = nameOfProperty(mod, (element.propertyName ?? element.name) as Ast.PropertyName);
    if (pattern.kind !== k.ObjectBindingPattern || element.dotDotDotToken || name === undefined || pattern.parent.kind !== k.VariableDeclaration) return undefined;
    const variable = pattern.parent as Ast.VariableDeclaration;
    if (!variable.initializer || !(variable.parent.flags & mod.host.backend.ast.NodeFlags.Const)) return undefined;
    return contextPathsOf(mod, variable.initializer, [name, ...path], depth + 1);
  }
  if (node.kind !== k.CallExpression) return undefined;
  const call = node as Ast.CallExpression;
  const read = contextReadAt(mod, call);
  if (read) {
    const declaration = declarationOf(mod, read.named);
    return declaration?.kind === k.VariableDeclaration && contextBinding(mod, read.named)
      ? [{ declaration: declaration as Ast.VariableDeclaration, path }] : undefined;
  }
  // A hook of the project returning what it reads of a context: each value it returns.
  const fn = calleeFunction(mod, call);
  if (!fn?.body || isExternalPath(fn.getSourceFile().fileName)) return undefined;
  const returned = returnsOf(mod, fn);
  if (!returned.length) return undefined;
  const out: { declaration: Ast.VariableDeclaration; path: readonly string[] }[] = [];
  for (const value of returned) {
    const found = contextPathsOf(mod, value, path, depth + 1);
    if (!found) return undefined;
    out.push(...found);
  }
  return out;
}

/** What a `const` an expression names was given (`useContext(FeedContext)` for `feed`), through other consts. */
function heldIn(mod: ModuleAnalysis, expression: Ast.Node): Ast.Node {
  let node = skipOuter(mod, expression);
  for (let depth = 0; depth < 8 && node.kind === mod.kind.Identifier; depth++) {
    const declaration = declarationOf(mod, node);
    const variable = declaration?.kind === mod.kind.VariableDeclaration ? declaration as Ast.VariableDeclaration : undefined;
    if (!variable?.initializer || variable.name.kind !== mod.kind.Identifier || !isConstName(mod, variable.name)) break;
    node = skipOuter(mod, variable.initializer);
  }
  return node;
}

/**
 * The `startPages()` calls an expression is what was returned by: the call, a `const`
 * holding it, a choice between them, or the call of a hook that returns one (in any module).
 */
function feedCalls(mod: ModuleAnalysis, expression: Ast.Node, depth: number): Ast.CallExpression[] | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (depth > 8) return undefined;
  if (node.kind === k.Identifier) {
    const declaration = declarationOf(mod, node);
    if (declaration?.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    return variable.initializer && isConstName(mod, variable.name) ? feedCalls(mod, variable.initializer, depth + 1) : undefined;
  }
  if (node.kind === k.ConditionalExpression) {
    const conditional = node as Ast.ConditionalExpression;
    const [a, b] = [feedCalls(mod, conditional.whenTrue, depth + 1), feedCalls(mod, conditional.whenFalse, depth + 1)];
    return a && b ? [...a, ...b] : undefined;
  }
  if (node.kind !== k.CallExpression) return undefined;
  const call = node as Ast.CallExpression;
  if (mod.schema.queryType && generatedEntry(mod, call) === START_PAGES) {
    // `startPages(todoFeed, arg)`: the feed's pages are those of the definition's operation, at its `definePages()`.
    const use = definitionUse(mod, call);
    const defined = use?.feed && use.fn?.parent;
    return [defined && defined.kind === k.CallExpression ? defined as Ast.CallExpression : call];
  }
  // `api.live(todoFeed, arg)`: a live feed, whose pages are those of the definition's operation too.
  const live = definitionUse(mod, call);
  if (live?.kind === 'live' && live.feed) {
    const defined = live.fn?.parent;
    return defined && defined.kind === k.CallExpression ? [defined as Ast.CallExpression] : undefined;
  }
  const fn = calleeFunction(mod, call);
  const returned = fn?.body ? returnsOf(mod, fn) : [];
  if (!returned.length) return undefined;
  const out: Ast.CallExpression[] = [];
  for (const expression of returned) {
    const found = feedCalls(mod, expression, depth + 1);
    if (!found) return undefined;
    out.push(...found);
  }
  return out;
}

/** See `PackageForms.memberSlotsOf`. */
export function memberSlotsOf(mod: ModuleAnalysis, expression: Ast.Node): readonly string[] {
  const found = parameterPathOf(mod, expression);
  if (!found || found.fn.getSourceFile().fileName !== mod.file) return [];
  const { fn, index, path } = found;
  const slots = mod.host.entryFor(fn)?.slots.filter((slot) => slot.index === index && slot.path.length > path.length &&
    path.every((segment, at) => slot.path[at] === segment)) ?? [];
  return [...new Set(slots.map((slot) => slot.path[path.length]!))];
}

/** `feed`, `props.feed` or `{ feed }` of a function's parameter: the function, the parameter and the property path into it. */
function parameterPathOf(mod: ModuleAnalysis, expression: Ast.Node, through: readonly Ast.Node[] = []): { fn: FnNode; index: number; path: readonly string[] } | undefined {
  const k = mod.kind;
  const names: string[] = [];
  let node = skipOuter(mod, expression);
  while (node.kind === k.PropertyAccessExpression) {
    names.unshift((node as Ast.PropertyAccessExpression).name.text);
    node = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
  }
  if (node.kind !== k.Identifier) return undefined;
  let declaration: Ast.Node | undefined = declarationOf(mod, node);
  // `const feed = feed`, or two consts that name each other: no parameter.
  if (!declaration || through.includes(declaration)) return undefined;
  const seen = [...through, declaration];
  // A `const { feed } = props` in the function: what `props` is.
  while (declaration?.kind === k.BindingElement || declaration?.kind === k.VariableDeclaration) {
    if (declaration.kind === k.VariableDeclaration) {
      const variable = declaration as Ast.VariableDeclaration;
      if (variable.name.kind !== k.Identifier || !variable.initializer || !isConstName(mod, variable.name)) return undefined;
      const inner = parameterPathOf(mod, variable.initializer, seen);
      return inner && { ...inner, path: [...inner.path, ...names] };
    }
    const element = declaration as Ast.BindingElement;
    if (element.parent.kind !== k.ObjectBindingPattern || element.dotDotDotToken) return undefined;
    const name = nameOfProperty(mod, (element.propertyName ?? element.name) as Ast.PropertyName);
    if (name === undefined) return undefined;
    names.unshift(name);
    const pattern = element.parent.parent;
    if (pattern.kind === k.VariableDeclaration) {
      const variable = pattern as Ast.VariableDeclaration;
      if (!variable.initializer || !(variable.parent.flags & mod.host.backend.ast.NodeFlags.Const)) return undefined;
      const inner = parameterPathOf(mod, variable.initializer, seen);
      return inner && { ...inner, path: [...inner.path, ...names] };
    }
    declaration = pattern;
  }
  if (declaration?.kind !== k.Parameter) return undefined;
  const fn = declaration.parent;
  if (!isFnNode(mod, fn)) return undefined;
  const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
  return index < 0 || (declaration as Ast.ParameterDeclaration).dotDotDotToken ? undefined : { fn, index, path: names };
}

/**
 * Where the feed a call or JSX element of this module passes for a parameter of the
 * function it calls comes from (argument `index`, then `path` into it): for
 * `Compiler.feedsOf`, which follows a feed handed down as a prop to its `startPages()`.
 */
export function feedsPassed(mod: ModuleAnalysis, node: CallLike, index: number, path: readonly string[]): FeedOrigin {
  const k = mod.kind;
  const origins: FeedOrigin[] = [];
  const descend = (expression: Ast.Node, rest: readonly string[]): void => void origins.push(feedAlong(mod, expression, rest, 0));
  if (isCallLike(mod, node)) {
    const arg = node.arguments?.[index];
    if (arg && arg.kind !== k.SpreadElement) descend(arg, path);
    else origins.push({ pages: [], params: [], lost: arg ? textOf(mod, arg) : textOf(mod, node) });
  } else {
    const [name, ...rest] = path;
    if (index === 0 && name !== undefined) {
      // The last attribute that gives the prop wins, as in JSX.
      for (const attribute of [...node.attributes.properties].reverse()) {
        if (attribute.kind === k.JsxSpreadAttribute) {
          descend((attribute as Ast.JsxSpreadAttribute).expression, path);
          break;
        }
        const { name: attributeName, initializer } = attribute as Ast.JsxAttribute;
        if (attributeName.kind !== k.Identifier || (attributeName as Ast.Identifier).text !== name) continue;
        const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
        if (expression) descend(expression, rest);
        break;
      }
    }
  }
  return mergeFeedOrigins(origins);
}

/**
 * Where the feed at `path` in a value comes from: the value's own origin (see
 * `feedOriginOf`), a member of an object literal written here or held in a `const`
 * (`{ feed, filter }`, the last that gives it winning, as in JS), or of a parameter or a
 * context the value is read from.
 */
function feedAlong(mod: ModuleAnalysis, expression: Ast.Node, path: readonly string[], depth: number): FeedOrigin {
  const k = mod.kind;
  const inner = skipOuter(mod, expression);
  if (!path.length) return feedOriginOf(mod, inner);
  if (depth < 8 && inner.kind === k.Identifier) {
    const declaration = declarationOf(mod, inner);
    const variable = declaration?.kind === k.VariableDeclaration ? declaration as Ast.VariableDeclaration : undefined;
    if (variable?.initializer && variable.name.kind === k.Identifier && isConstName(mod, variable.name) &&
        skipOuter(mod, variable.initializer).kind === k.ObjectLiteralExpression) return feedAlong(mod, variable.initializer, path, depth + 1);
  }
  if (inner.kind === k.ObjectLiteralExpression) {
    for (const property of [...(inner as Ast.ObjectLiteralExpression).properties].reverse()) {
      if (property.kind === k.SpreadAssignment) return feedAlong(mod, (property as Ast.SpreadAssignment).expression, path, depth + 1);
      const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
      if (name !== path[0]) continue;
      if (property.kind === k.PropertyAssignment) return feedAlong(mod, (property as Ast.PropertyAssignment).initializer, path.slice(1), depth + 1);
      if (property.kind === k.ShorthandPropertyAssignment) return feedAlong(mod, (property as Ast.ShorthandPropertyAssignment).name, path.slice(1), depth + 1);
      break;
    }
    return { pages: [], params: [], lost: textOf(mod, expression) };
  }
  const param = parameterPathOf(mod, inner);
  if (param) return { pages: [], params: [{ ...param, path: [...param.path, ...path] }] };
  const contexts = contextPathsOf(mod, inner, path, 0);
  return contexts ? { pages: [], params: [], contexts } : { pages: [], params: [], lost: textOf(mod, heldIn(mod, expression)) };
}

/**
 * Where the feed this module's providers of a context put in its value at `path` comes
 * from (`<FeedContext.Provider value={feed}>`, `value={{ feed, filter }}`, also made with
 * `useMemo(() => ({ feed }), deps)`): for `Compiler.feedsOf`, which follows a feed read
 * from a context to the `startPages()` of each provider.
 */
export function contextFeeds(mod: ModuleAnalysis, declaration: Ast.VariableDeclaration, path: readonly string[]): FeedOrigin {
  const k = mod.kind;
  const origins: FeedOrigin[] = [];
  for (const node of prepare(mod).calls) {
    const named = providerNamed(mod, node);
    if (!named || !same(declarationOf(mod, named), declaration)) continue;
    const value = jsxAttributes(mod, node as Ast.JsxOpeningElement | Ast.JsxSelfClosingElement).get('value');
    if (!value) {
      origins.push({ pages: [], params: [], lost: textOf(mod, node) });
      continue;
    }
    // `useMemo(() => ({ feed }), deps)`: what the function returns.
    const unwrap = (expression: Ast.Node, depth: number): Ast.Node[] => {
      const inner = skipOuter(mod, expression);
      if (depth < 4 && inner.kind === k.Identifier) {
        const held = declarationOf(mod, inner);
        const initializer = held?.kind === k.VariableDeclaration && isConstName(mod, (held as Ast.VariableDeclaration).name)
          ? (held as Ast.VariableDeclaration).initializer : undefined;
        if (initializer && skipOuter(mod, initializer).kind === k.CallExpression && hookName(mod, (skipOuter(mod, initializer) as Ast.CallExpression).expression) === 'useMemo') {
          return unwrap(initializer, depth + 1);
        }
      }
      if (inner.kind === k.CallExpression && hookName(mod, (inner as Ast.CallExpression).expression) === 'useMemo') {
        const made = (inner as Ast.CallExpression).arguments[0] && skipOuter(mod, (inner as Ast.CallExpression).arguments[0]!);
        if (made && isFunctionLiteral(mod, made)) return returnsOf(mod, made).flatMap((returned) => unwrap(returned, depth + 1));
      }
      return [expression];
    };
    for (const expression of unwrap(value, 0)) origins.push(feedAlong(mod, expression, path, 0));
  }
  return mergeFeedOrigins(origins);
}

/**
 * What a call or JSX element of this module passes for a callback parameter of the
 * function it calls (argument `index`, then `path` into it): for `bindersOf`, which
 * collects the functions bound to a callback across the project.
 */
export function callbacksPassed(mod: ModuleAnalysis, node: CallLike, index: number, path: readonly string[], forResult: boolean): Passed {
  const k = mod.kind;
  const out: Passed = { fns: [], params: [] };
  const descend = (expression: Ast.Node, rest: readonly string[]): void => {
    const found = functionsAlong(mod, expression, rest, forResult);
    out.fns.push(...found.fns);
    out.params.push(...found.params);
    // (Something passed that may be any function is reported where it is passed: see `bindCallbacks`. A value typed
    // any is kept apart, `untyped`: a component it may be is not reported there, see `spreadTagged`.)
    if (found.unknown && typedAnyValue(mod, found.unknown)) out.untyped ??= found.unknown;
  };
  if (isCallLike(mod, node)) {
    if (forResult) {
      for (const arg of argumentsAt(mod, node, index)) descend(arg, path);
    } else {
      const arg = node.arguments?.[index];
      if (arg && arg.kind !== k.SpreadElement) descend(arg, path);
    }
    return out;
  }
  const [name, ...rest] = path;
  if (index !== 0 || name === undefined) return out;
  for (const attribute of node.attributes.properties) {
    if (attribute.kind === k.JsxSpreadAttribute) {
      descend((attribute as Ast.JsxSpreadAttribute).expression, path);
      continue;
    }
    const { name: attributeName, initializer } = attribute as Ast.JsxAttribute;
    if (attributeName.kind !== k.Identifier || (attributeName as Ast.Identifier).text !== name) continue;
    const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
    if (expression) descend(expression, rest);
  }
  if (name === 'children') for (const child of jsxChildren(mod, node)) descend(child, rest);
  return out;
}

