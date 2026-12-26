/**
 * The component a loader handed to `lazy()` (React, `preact/compat`) or `dynamic()`
 * (`next/dynamic`) loads, read from its code: the `import()` call and the export taken of
 * the module. One reading for every use: what a JSX tag renders (`loaded-components.ts`) and what a
 * server module reaches (`server.ts`). Syntax only: the caller resolves the specifier.
 *
 * Forms followed, with an expression or a block body, `async` or not:
 * - `() => import('./X')`: the default export;
 * - `() => import('./X').then((m) => m.X)`, `.then(({ X }) => X)`, `.then((m) => ({ default: m.X }))`;
 * - `async () => (await import('./X')).X`, `async () => ({ default: (await import('./X')).X })`;
 * - `dynamic({ loader: () => import('./X') })`, `dynamic({ loader })` (the loader of the options object).
 *
 * Where an object gives `default` or `loader`, the last property that may set it counts: one spread after it
 * (`{ default: m.X, ...m.override }`) may replace it, and the loader is not read.
 */
import type { Ast } from '../checker/backend.ts';

type Kind = typeof Ast.SyntaxKind;

/** What a loader loads: the `import()` call, its specifier (a string written out), and the export taken (`default`). */
export interface Loaded {
  load: Ast.CallExpression;
  specifier: Ast.StringLiteral;
  name: string;
}

/** The loader a call of `lazy()` / `dynamic()` is handed: its first argument, or the `loader` of an options object there. */
export function loaderArgument(k: Kind, call: Ast.CallExpression): Ast.Node | undefined {
  const [first] = call.arguments;
  const argument = first && unwrap(k, first);
  if (argument?.kind !== k.ObjectLiteralExpression) return argument;
  // `{ loader }`, `{ loader: load }`, `{ loader() { ... } }`: the last that may set it. A spread or a computed key after
  // it may replace it (`{ loader: a, ...options }`): the object is the loader then, which reads as none (see `lastSetting`).
  const setting = lastSetting(k, argument as Ast.ObjectLiteralExpression, 'loader');
  if (!setting) return undefined;
  if (setting.kind === k.PropertyAssignment) return unwrap(k, (setting as Ast.PropertyAssignment).initializer);
  if (setting.kind === k.ShorthandPropertyAssignment) return (setting as Ast.ShorthandPropertyAssignment).name;
  if (setting.kind === k.MethodDeclaration) return setting;
  return argument;
}

/**
 * The property of an object literal that gives it `name`, as the object is made: the last one written with that name,
 * or a spread or computed key written after it, which may replace it (that one is returned, for the caller to refuse).
 * Undefined when nothing names it.
 */
export function lastSetting(k: Kind, object: Ast.ObjectLiteralExpression, name: string): Ast.Node | undefined {
  let found: Ast.Node | undefined;
  for (const property of object.properties) {
    if (property.kind === k.SpreadAssignment) {
      if (found) found = property;
      continue;
    }
    const key = (property as Ast.PropertyAssignment).name;
    const named = key && nameOf(k, key);
    if (named === name) found = property;
    else if (named === undefined && found) found = property;
  }
  return found;
}

/** A spread or computed key of an object literal that may replace the `name` written before it (see `lastSetting`). */
export function replacedBy(k: Kind, object: Ast.ObjectLiteralExpression, name: string): Ast.Node | undefined {
  const setting = lastSetting(k, object, name);
  return setting && (setting.kind === k.SpreadAssignment || nameOf(k, (setting as Ast.PropertyAssignment).name) === undefined) ? setting : undefined;
}

/**
 * What a loader function loads (see the forms above), or undefined: not a function, or
 * one whose returns are not all one `import()` of a string written out and one export of it.
 */
export function loadedBy(k: Kind, loader: Ast.Node): Loaded | undefined {
  const fn = unwrap(k, loader);
  if (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression && fn.kind !== k.MethodDeclaration) return undefined;
  const returns = returnsOf(k, fn);
  if (!returns.length) return undefined;
  let found: Loaded | undefined;
  for (const returned of returns) {
    const taken = exportTaken(k, returned, (node) => importCall(k, node));
    if (!taken || (found && (found.name !== taken.name || found.specifier.text !== taken.specifier.text))) return undefined;
    found ??= taken;
  }
  return found;
}

/** Whether a function contains an `import()` call: a loader, read or not. */
export function loadsModule(k: Kind, fn: Ast.Node): boolean {
  let found = false;
  const visit = (node: Ast.Node): void => {
    if (found) return;
    if (node.kind === k.CallExpression && (node as Ast.CallExpression).expression.kind === k.ImportKeyword) found = true;
    else node.forEachChild(visit);
  };
  visit(fn);
  return found;
}

/** The component an expression is, of a module `moduleOf` names: the module (its default export), `module.X`, `{ default: module.X }`, `module.then(pick)`. */
function exportTaken(k: Kind, expression: Ast.Node, moduleOf: (node: Ast.Node) => Ast.CallExpression | undefined): Loaded | undefined {
  const node = unwrap(k, expression);
  const loaded = (load: Ast.CallExpression | undefined, name: string): Loaded | undefined => {
    const specifier = load?.arguments[0] && unwrap(k, load.arguments[0]);
    return load && specifier && (specifier.kind === k.StringLiteral || specifier.kind === k.NoSubstitutionTemplateLiteral)
      ? { load, specifier: specifier as Ast.StringLiteral, name } : undefined;
  };
  const whole = moduleOf(node);
  if (whole) return loaded(whole, 'default');
  if (node.kind === k.ObjectLiteralExpression) {
    // `{ default: module.X }`: what React takes from the module a loader resolves to.
    // (The last that sets it: a spread after it, `{ default: module.X, ...module.override }`, may replace it.)
    const own = lastSetting(k, node as Ast.ObjectLiteralExpression, 'default');
    return own?.kind === k.PropertyAssignment ? member(k, (own as Ast.PropertyAssignment).initializer, moduleOf, loaded) : undefined;
  }
  const picked = member(k, node, moduleOf, loaded);
  if (picked) return picked;
  if (node.kind !== k.CallExpression) return undefined;
  // `import('./X').then((m) => m.X)`: what the callback returns of the module it is given.
  const call = node as Ast.CallExpression;
  const callee = unwrap(k, call.expression);
  if (callee.kind !== k.PropertyAccessExpression || (callee as Ast.PropertyAccessExpression).name.text !== 'then' || call.arguments.length !== 1) return undefined;
  const load = moduleOf(unwrap(k, (callee as Ast.PropertyAccessExpression).expression));
  const pick = unwrap(k, call.arguments[0]!);
  if (!load || (pick.kind !== k.ArrowFunction && pick.kind !== k.FunctionExpression)) return undefined;
  const [parameter] = (pick as Ast.ArrowFunction).parameters;
  if (!parameter) return undefined;
  const binding = parameter.name;
  const returns = returnsOf(k, pick);
  if (returns.length !== 1) return undefined;
  if (binding.kind === k.Identifier) {
    const name = (binding as Ast.Identifier).text;
    return exportTaken(k, returns[0]!, (inner) => (inner.kind === k.Identifier && (inner as Ast.Identifier).text === name ? load : undefined));
  }
  // `({ X }) => X`, `({ X: Y }) => ({ default: Y })`.
  if (binding.kind !== k.ObjectBindingPattern) return undefined;
  let returned = unwrap(k, returns[0]!);
  if (returned.kind === k.ObjectLiteralExpression) {
    const own = lastSetting(k, returned as Ast.ObjectLiteralExpression, 'default');
    if (own?.kind !== k.PropertyAssignment) return undefined;
    returned = unwrap(k, (own as Ast.PropertyAssignment).initializer);
  }
  if (returned.kind !== k.Identifier) return undefined;
  for (const element of (binding as Ast.ObjectBindingPattern).elements) {
    if (element.dotDotDotToken || element.name?.kind !== k.Identifier || (element.name as Ast.Identifier).text !== (returned as Ast.Identifier).text) continue;
    const name = element.propertyName ? nameOf(k, element.propertyName) : (element.name as Ast.Identifier).text;
    return name === undefined ? undefined : loaded(load, name);
  }
  return undefined;
}

/** `module.X`, `module['X']` of a module `moduleOf` names: that export. */
function member(k: Kind, expression: Ast.Node, moduleOf: (node: Ast.Node) => Ast.CallExpression | undefined,
  loaded: (load: Ast.CallExpression | undefined, name: string) => Loaded | undefined): Loaded | undefined {
  const node = unwrap(k, expression);
  if (node.kind === k.PropertyAccessExpression) {
    const load = moduleOf(unwrap(k, (node as Ast.PropertyAccessExpression).expression));
    return load ? loaded(load, (node as Ast.PropertyAccessExpression).name.text) : undefined;
  }
  if (node.kind === k.ElementAccessExpression) {
    const key = unwrap(k, (node as Ast.ElementAccessExpression).argumentExpression);
    const load = moduleOf(unwrap(k, (node as Ast.ElementAccessExpression).expression));
    return load && (key.kind === k.StringLiteral || key.kind === k.NoSubstitutionTemplateLiteral) ? loaded(load, (key as Ast.StringLiteral).text) : undefined;
  }
  return undefined;
}

/** An `import(...)` call. */
function importCall(k: Kind, node: Ast.Node): Ast.CallExpression | undefined {
  return node.kind === k.CallExpression && (node as Ast.CallExpression).expression.kind === k.ImportKeyword ? node as Ast.CallExpression : undefined;
}

/** What a function returns: its expression body, or each `return` of its block (not of functions in it). */
function returnsOf(k: Kind, fn: Ast.Node): Ast.Node[] {
  const body = (fn as { body?: Ast.Node }).body;
  if (!body) return [];
  if (body.kind !== k.Block) return [body];
  const out: Ast.Node[] = [];
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.ArrowFunction || node.kind === k.FunctionExpression || node.kind === k.FunctionDeclaration ||
      node.kind === k.MethodDeclaration || node.kind === k.GetAccessor || node.kind === k.SetAccessor || node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) return;
    if (node.kind === k.ReturnStatement) {
      const expression = (node as Ast.ReturnStatement).expression;
      if (expression) out.push(expression);
      return;
    }
    node.forEachChild(visit);
  };
  body.forEachChild(visit);
  return out;
}

/** Without parentheses, casts, `!`, `satisfies` and `await`. */
function unwrap(k: Kind, node: Ast.Node): Ast.Node {
  let at = node;
  while (at.kind === k.ParenthesizedExpression || at.kind === k.AsExpression || at.kind === k.NonNullExpression ||
    at.kind === k.SatisfiesExpression || at.kind === k.TypeAssertionExpression || at.kind === k.AwaitExpression) {
    at = (at as Ast.ParenthesizedExpression).expression;
  }
  return at;
}

/** A property name written out: an identifier, a string. */
function nameOf(k: Kind, name: Ast.Node): string | undefined {
  return name.kind === k.Identifier || name.kind === k.StringLiteral || name.kind === k.NoSubstitutionTemplateLiteral
    ? (name as Ast.Identifier).text : undefined;
}
