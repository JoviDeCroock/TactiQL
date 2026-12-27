/**
 * Whether the key data is read by (`account[key]`) may be a name its type does not have, because the code casts it
 * (`'imageUrl' as keyof Known`): there, or anywhere in the project the key comes from, found as the function a call runs is
 * (see callbacks/function-origins.ts). A key no cast is found for is one of the names its type says.
 */
import type { Ast } from '../../checker/backend.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { originsOf } from '../callbacks/function-origins.ts';
import { typeAt } from '../checker-access.ts';
import { isFunctionLiteral, skipOuter } from '../syntax-helpers.ts';
import { namesKeys } from './key-types.ts';
import { listedKey } from './listed-keys.ts';

/** Whether a key of the function is one the code casts, there or where it comes from. */
export function castKeys(mod: ModuleAnalysis): (key: Ast.Node) => boolean {
  return (key) => skipOuter(mod, key) !== key ? !listedKey(mod, key, (declaration) => listOf(mod, declaration)) : !!keptKeys(mod, key)?.cast;
}

/** Whether a key the project puts where this one comes from is cast, and the names it is written as. */
const keptKeys = (mod: ModuleAnalysis, key: Ast.Node) => (namesKeys(mod, typeAt(mod, key)) ? mod.host.functionsKept(originsOf(mod, key, true)) : undefined);

/**
 * The names a key has at run time that its type does not say, where the project writes them: `imageUrl` of `const key =
 * 'imageUrl' as keyof Known`. (What is cast and is no name written there, `event.target.value as keyof Known`, is taken at
 * its word.)
 */
export function namesForced(mod: ModuleAnalysis, key: Ast.Node): readonly string[] {
  return keptKeys(mod, key)?.names ?? [];
}

/** The list a name is given the items of: `for (const key of keys)`, `keys.map((key) => ...)`. */
function listOf(mod: ModuleAnalysis, declaration: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  if (declaration.kind === k.VariableDeclaration) {
    const loop = declaration.parent.parent;
    return loop?.kind === k.ForOfStatement ? (loop as Ast.ForOfStatement).expression : undefined;
  }
  const fn = declaration.parent;
  if (declaration.kind !== k.Parameter || !isFunctionLiteral(mod, fn) || (declaration as Ast.ParameterDeclaration).type) return undefined;
  const call = fn.parent;
  if (call?.kind !== k.CallExpression || (call as Ast.CallExpression).arguments[0] !== fn) return undefined;
  let callee: Ast.Node = (call as Ast.CallExpression).expression;
  if (callee.kind !== k.PropertyAccessExpression) return undefined;
  callee = (callee as Ast.PropertyAccessExpression).expression;
  while (callee.kind === k.ParenthesizedExpression) callee = (callee as Ast.ParenthesizedExpression).expression;
  return callee;
}
