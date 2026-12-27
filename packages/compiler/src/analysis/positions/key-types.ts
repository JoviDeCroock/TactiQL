/** What a cast makes a key (`'imageUrl' as keyof Known`), and which types keys have. */
import type { Ast, Sync } from '../../checker/backend.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { typeAt } from '../checker-access.ts';
import { listItemTypes, unionMembers } from '../packages/row-types.ts';
import { skipOuter, textOf } from '../syntax-helpers.ts';
import { keyNames, listsOtherKeys } from './listed-keys.ts';

/** Whether a value is a cast, but `as const`. */
export function isCast(mod: ModuleAnalysis, value: Ast.Node | undefined): boolean {
  const k = mod.kind;
  let at = value;
  while (at?.kind === k.ParenthesizedExpression) at = (at as Ast.ParenthesizedExpression).expression;
  return (at?.kind === k.AsExpression || at?.kind === k.TypeAssertionExpression) && textOf(mod, (at as Ast.AsExpression).type) !== 'const';
}

/** Whether a value is a cast that may make a key of a name the type does not have: not `['slug'] as (keyof Known)[]`, whose names are the type's. */
export function forcesKey(mod: ModuleAnalysis, value: Ast.Node | undefined): boolean {
  if (!value || !isCast(mod, value)) return false;
  // (`Object.keys(account) as (keyof Known)[]`: what is listed is there, of an object with no other names.)
  if (textOf(mod, skipOuter(mod, value)).startsWith('Object.keys(')) return listsOtherKeys(mod, value, typeAt(mod, value));
  const written = writtenIn(mod, value);
  return !written.length || !written.every((each) => each.kind === mod.kind.StringLiteral) || forcedNames(mod, value).length > 0;
}

/** The names written in a cast that its type does not have: `imageUrl` of `'imageUrl' as keyof Known`. */
export function forcedNames(mod: ModuleAnalysis, value: Ast.Node): readonly string[] {
  let cast = value;
  while (cast.kind === mod.kind.ParenthesizedExpression) cast = (cast as Ast.ParenthesizedExpression).expression;
  const names = keyNames(mod, typeAt(mod, cast));
  return writtenIn(mod, value).flatMap((each) => (each.kind === mod.kind.StringLiteral && !names.has((each as Ast.StringLiteral).text) ? [(each as Ast.StringLiteral).text] : []));
}

/** What a cast is written of: the items of a list written there. */
function writtenIn(mod: ModuleAnalysis, value: Ast.Node): readonly Ast.Node[] {
  const plain = skipOuter(mod, value);
  return plain.kind === mod.kind.ArrayLiteralExpression ? (plain as Ast.ArrayLiteralExpression).elements.map((each) => skipOuter(mod, each)) : [plain];
}

/** Whether a type is one of keys a type names: `keyof Known`, some of its names, a type parameter that extends those. (Text of any kind reads no field of a type.) */
export function namesKeys(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  return unionMembers(mod, [withoutNullish(mod, type)]).some(({ flags }) => !!(flags & (TypeFlags.StringLiteral | TypeFlags.NumberLiteral | TypeFlags.Index | TypeFlags.Instantiable)));
}

/** Whether a value of a type may be such a key, or hold one under `path`: under no name, a list (its items), or what a library made for one (`Context<keyof Known>`). */
export function mayHoldKeys(mod: ModuleAnalysis, type: Sync.Type, path: readonly string[]): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  return unionMembers(mod, [withoutNullish(mod, type)]).some((each) => {
    if (each.flags & (TypeFlags.Any | TypeFlags.Unknown) || namesKeys(mod, each)) return true;
    if (!(each.flags & (TypeFlags.Object | TypeFlags.Intersection))) return false;
    return path.length > 0 || [...listItemTypes(mod, each), ...mod.facts.typeArguments(each), ...(each.getAliasSymbol() ? each.getAliasTypeArguments() : [])].some((part) => namesKeys(mod, part));
  });
}
