/** Which of what a call of the language is given it gives back: the same objects, or a list, iterator, Map or Set of them. */
import type { FnNode } from '../analysis-types.ts';
import type { Ast } from '../../checker/backend.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isGlobalObject } from '../spreads/held-values.ts';
import { calleeMember, isFunctionLiteral, skipOuter } from '../syntax-helpers.ts';
import { returnsOf } from './lost-reads.ts';

/** Methods of a list, Map, Set or iterator that give back what it holds. */
const OWN_ITEMS = new Set(['get', 'values', 'keys', 'entries', 'at', 'find', 'findLast', 'pop', 'shift', 'next', 'slice', 'filter', 'toReversed', 'toSorted', 'splice',
  'reverse', 'sort', 'flat', 'toSpliced', 'concat', 'with', 'fill', 'copyWithin', 'union', 'intersection', 'difference', 'symmetricDifference', 'take', 'drop', 'toArray']);

/** Of those, the ones that put what they are given beside it: from which argument on. */
const ADDED_FROM: ReadonlyMap<string, number> = new Map([['concat', 0], ['toSpliced', 2], ['with', 1], ['fill', 0], ['union', 0], ['symmetricDifference', 0]]);

/** Functions of a global object that give back what is in their first argument, or in each. */
const OF_FIRST: Readonly<Record<string, ReadonlySet<string>>> = {
  Array: new Set(['from']), Object: new Set(['values', 'entries', 'fromEntries', 'groupBy', 'freeze', 'seal']), Map: new Set(['groupBy']),
  Promise: new Set(['all', 'race', 'any', 'resolve']), Iterator: new Set(['from']),
};
const OF_EACH: Readonly<Record<string, ReadonlySet<string>>> = { Array: new Set(['of']), Object: new Set(['assign']) };

/** The expressions a call gives the objects of back from: its receiver, its arguments, what its callback returns. None for any other call. */
export function itemsBack(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression, receiver: Ast.Node | undefined): readonly Ast.Node[] {
  const args = call.arguments ?? [];
  if (call.kind === mod.kind.NewExpression) return ['Array', 'Map', 'Set'].some((name) => isGlobalObject(mod, call.expression, name)) ? args : [];
  const method = calleeMember(mod, call.expression)?.name;
  if (method === undefined) return isGlobalObject(mod, call.expression, 'structuredClone') ? args.slice(0, 1) : [];
  if (!receiver) return [];
  const made = (index: number): readonly Ast.Node[] | undefined => {
    const callback = args[index] && skipOuter(mod, args[index]);
    return callback && isFunctionLiteral(mod, callback) ? returnsOf(mod, callback as FnNode) : undefined;
  };
  const named = (table: Readonly<Record<string, ReadonlySet<string>>>) => Object.keys(table).some((name) => table[name]!.has(method) && isGlobalObject(mod, receiver, name));
  if (named(OF_FIRST)) return (method === 'from' ? made(1) : undefined) ?? args.slice(0, 1);
  if (named(OF_EACH)) return args;
  if (method === 'map' || method === 'flatMap') return made(0) ?? [];
  if (method === 'reduce' || method === 'reduceRight') return [...made(0) ?? [], ...args.slice(1, 2)];
  if (!OWN_ITEMS.has(method)) return [];
  const added = ADDED_FROM.get(method);
  return added === undefined ? [receiver] : [receiver, ...args.slice(added)];
}
