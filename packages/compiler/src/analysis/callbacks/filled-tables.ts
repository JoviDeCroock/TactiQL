/**
 * The functions written in a table, list or Map of the project, or put there by this module after it is made: for a call by a type
 * written apart from them (`const shows = new Map<string, Show>(); shows.set('done', showDone); shows.get(kind)!(todo)`),
 * where `functionsCalled` stops at the write. What another module puts there is held to the type.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast } from '../../checker/backend.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isExternalPath } from '../builtins.ts';
import { isConstName } from '../bindings/assignments.ts';
import { declarationOf } from '../checker-access.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { isGlobalObject } from '../spreads/held-values.ts';
import { namesOf } from '../spreads/variable-names.ts';
import { calleeMember, isFunctionLiteral, isWrapper, skipOuter } from '../syntax-helpers.ts';
import { valuesPut } from '../written-places.ts';
import { callbacksIn } from './bound-callbacks.ts';

/** The methods that put what they are given in a list, Map or Set. */
const PUTS = new Set(['push', 'unshift', 'splice', 'fill', 'set', 'add']);

/** `whole`: also those the table is written with, where nothing else says which of them it is. */
export function functionsPutIn(mod: ModuleAnalysis, callee: Ast.Node, whole: boolean): readonly FnNode[] {
  const k = mod.kind;
  const table = tableOf(mod, callee, 0);
  if (!table) return [];
  const { variable, name } = table;
  const values: Ast.Node[] = [];
  /** A value in the table, by the name it has there where it has one: not another member than the one called. */
  const put = (value: Ast.Node, at: string | undefined): void => {
    if (name === undefined || at === undefined || at === name) values.push(value);
  };
  const written = (value: Ast.Node, depth: number): void => {
    const plain = skipOuter(mod, value);
    if (depth > 3) return;
    if (plain.kind === k.ArrayLiteralExpression) for (const item of (plain as Ast.ArrayLiteralExpression).elements) written(item, depth + 1);
    else if (plain.kind === k.NewExpression) for (const given of (plain as Ast.NewExpression).arguments ?? []) written(given, depth + 1);
    else if (plain.kind === k.ObjectLiteralExpression) {
      for (const property of (plain as Ast.ObjectLiteralExpression).properties) {
        const at = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
        if (property.kind === k.PropertyAssignment) put((property as Ast.PropertyAssignment).initializer, at);
        else if (property.kind === k.ShorthandPropertyAssignment) put((property as Ast.ShorthandPropertyAssignment).name, at);
      }
    } else put(plain, undefined);
  };
  if (whole) written(variable.initializer!, 0);
  for (const reference of namesOf(mod, variable) ?? []) {
    let place: Ast.Node = reference;
    let at: string | undefined;
    // `Object.assign(shows, { done: showDone })`
    const into = place.parent?.kind === k.CallExpression ? place.parent as Ast.CallExpression : undefined;
    const assigns = into?.arguments[0] === place ? calleeMember(mod, into.expression) : undefined;
    if (assigns?.name === 'assign' && isGlobalObject(mod, assigns.receiver, 'Object')) for (const given of into!.arguments.slice(1)) written(given, 0);
    for (;;) {
      while (place.parent && isWrapper(mod, place.parent)) place = place.parent;
      const member = place.parent && calleeMember(mod, place.parent);
      if (!member || skipOuter(mod, member.receiver) !== skipOuter(mod, place)) break;
      place = place.parent;
      at = member.name;
    }
    const call = place.parent?.kind === k.CallExpression && (place.parent as Ast.CallExpression).expression === place ? place.parent as Ast.CallExpression : undefined;
    if (call && at !== undefined && PUTS.has(at)) for (const given of call.arguments) written(given, 0);
    else if (!call && place !== reference) for (const value of valuesPut(mod, skipOuter(mod, place)) ?? []) put(value, at);
  }
  return values.flatMap((value) => {
    const { fns, params } = callbacksIn(mod, value);
    return [...fns, ...params.flatMap((param) => mod.host.bindersOf(param.fn, param.index, param.path).fns)];
  });
}

/** The `const` of the project a callee is taken out of, and the member's name where it is one: `shows` of `shows.done`, `shows[kind]`, `shows.get(kind)`, and of `show` in `shows.map((show) => show(todo))` or `for (const show of shows)`. */
function tableOf(mod: ModuleAnalysis, callee: Ast.Node, depth: number): { variable: Ast.VariableDeclaration; name: string | undefined } | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, callee);
  if (depth > 6) return undefined;
  if (node.kind === k.CallExpression) {
    const { expression, arguments: given } = node as Ast.CallExpression;
    const member = calleeMember(mod, expression);
    // (`Array.from(shows)`, `Object.values(shows)`)
    const listed = member && ['Array', 'Object'].some((name) => isGlobalObject(mod, member.receiver, name)) ? given[0] : member?.receiver;
    return listed && unnamed(tableOf(mod, listed, depth + 1));
  }
  // `[...shows]`
  const [first] = node.kind === k.ArrayLiteralExpression ? (node as Ast.ArrayLiteralExpression).elements : [];
  if (first?.kind === k.SpreadElement) return unnamed(tableOf(mod, (first as Ast.SpreadElement).expression, depth + 1));
  const member = calleeMember(mod, node);
  if (member) {
    const table = tableOf(mod, member.receiver, depth + 1);
    return table && { ...table, name: member.name };
  }
  const declaration = node.kind === k.Identifier ? declarationOf(mod, node) : undefined;
  if (!declaration || isExternalPath(declaration.getSourceFile().fileName)) return undefined;
  if (declaration.kind === k.Parameter) {
    // (The function handed to a method of the table, `shows.forEach((show) => ...)`.)
    let given: Ast.Node | undefined = isFunctionLiteral(mod, declaration.parent) ? declaration.parent : undefined;
    while (given?.parent && isWrapper(mod, given.parent)) given = given.parent;
    const run = given?.parent;
    const method = run?.kind === k.CallExpression && (run as Ast.CallExpression).arguments.some((argument) => argument === given) ? calleeMember(mod, (run as Ast.CallExpression).expression) : undefined;
    return method && unnamed(tableOf(mod, method.receiver, depth + 1));
  }
  if (declaration.kind !== k.VariableDeclaration || !isConstName(mod, (declaration as Ast.VariableDeclaration).name)) return undefined;
  const loop = declaration.parent?.parent;
  if (loop?.kind === k.ForOfStatement) return unnamed(tableOf(mod, (loop as Ast.ForOfStatement).expression, depth + 1));
  const { initializer } = declaration as Ast.VariableDeclaration;
  const made = initializer && skipOuter(mod, initializer);
  if (!made) return undefined;
  return made.kind === k.ArrayLiteralExpression || made.kind === k.ObjectLiteralExpression || made.kind === k.NewExpression
    ? { variable: declaration as Ast.VariableDeclaration, name: undefined } : tableOf(mod, made, depth + 1);
}

function unnamed<T extends { name: string | undefined }>(table: T | undefined): T | undefined {
  return table && { ...table, name: undefined };
}
