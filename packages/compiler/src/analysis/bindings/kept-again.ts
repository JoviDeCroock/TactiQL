/** Where a list a function makes goes under something other than a name of its own, and is filled there: kept in a Map or a list, given back by a function. */
import type { FnNode } from '../analysis-types.ts';
import type { Ast } from '../../checker/backend.ts';
import { FILLERS } from '../builtins.ts';
import { same } from '../../shared/node-keys.ts';
import { declarationOf, symbolAt, symbolReferences } from '../checker-access.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { outermost } from '../owners/comparators.ts';
import { returnedExpressions } from '../spreads/returned-items.ts';
import { calleeMember, isFunctionLiteral, skipOuter } from '../syntax-helpers.ts';
import { isConstName } from './assignments.ts';
import { valuesOf } from './fill-names.ts';

/** The name of the collection a call puts its arguments into (`by` of `by.set('a', rows)`): a list put in is filled through it. */
export function keeperOf(mod: ModuleAnalysis, call: Ast.CallExpression): Ast.Identifier | undefined {
  const member = calleeMember(mod, call.expression);
  return member && FILLERS.has(member.name ?? '') && member.receiver.kind === mod.kind.Identifier ? member.receiver as Ast.Identifier : undefined;
}

/** The parameter of a reduce's callback that is the list it is seeded with (`seed`, its second argument). */
export function seedOf(mod: ModuleAnalysis, call: Ast.CallExpression, seed: Ast.Node): Ast.Identifier | undefined {
  const name = calleeMember(mod, call.expression)?.name;
  if ((name !== 'reduce' && name !== 'reduceRight') || !same(call.arguments[1], seed)) return undefined;
  const callback = skipOuter(mod, call.arguments[0]!);
  const first = isFunctionLiteral(mod, callback) ? callback.parameters[0]?.name : undefined;
  return first?.kind === mod.kind.Identifier ? first as Ast.Identifier : undefined;
}

/** Whether a function gives back what it is passed at `index` (`function add(rows, todo) { rows.push(todo); return rows; }`). */
export function givesBack(mod: ModuleAnalysis, fn: FnNode, index: number): boolean {
  const k = mod.kind;
  const name = fn.parameters[index]?.name;
  if (name?.kind !== k.Identifier || (fn as Ast.FunctionDeclaration).asteriskToken ||
      (fn as Ast.FunctionDeclaration).modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword)) return false;
  return (returnedExpressions(mod, fn) ?? []).some((returned) => valuesOf(mod, returned).some((value) =>
    value.kind === k.Identifier && (value as Ast.Identifier).text === (name as Ast.Identifier).text));
}

/** The uses of a list under each `const` name it has (`const same = rows`), from any of them. */
export function usesOfList(mod: ModuleAnalysis, name: Ast.Identifier): Ast.Node[] {
  const k = mod.kind;
  let first: Ast.Node = name;
  for (let depth = 0; depth < 8; depth++) {
    const declared = declarationOf(mod, first);
    const { initializer, name: bound } = declared as Ast.VariableDeclaration ?? {};
    const made = declared?.kind === k.VariableDeclaration && initializer && isConstName(mod, bound) ? skipOuter(mod, initializer) : undefined;
    if (made?.kind !== k.Identifier) break;
    first = made;
  }
  const out: Ast.Node[] = [];
  const names = [first];
  const seen = new Set<number>();
  for (const each of names) {
    const symbol = symbolAt(mod, each);
    if (!symbol || seen.has(symbol.id)) continue;
    seen.add(symbol.id);
    for (const handle of symbolReferences(mod, symbol)) {
      const reference = handle.resolve();
      if (!reference) continue;
      out.push(reference);
      const at = outermost(mod, reference);
      const alias = at.parent as Ast.VariableDeclaration | undefined;
      if (alias?.kind === k.VariableDeclaration && same(alias.initializer, at) && alias.name.kind === k.Identifier && isConstName(mod, alias.name)) names.push(alias.name);
    }
  }
  return out;
}
