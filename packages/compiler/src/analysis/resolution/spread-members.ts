/**
 * What a spread does to the members written before it in an object literal: `{ todo: a, ...(flag ? { todo: b } : {}) }`
 * holds `b` or `a`.
 */
import type { Value } from '../analysis-types.ts';
import { lazyValue } from '../analyze-functions.ts';
import { EMPTY } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { type Lazy } from '../../checker/text-reads.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { typeAt } from '../checker-access.ts';
import { slotTarget } from '../owners/owner-guards.ts';
import { memberOf } from './member-types.ts';
import { mergeLost, union } from './traced-values.ts';

/** The members an object literal has so far: what each is written as, or how it is worked out. A name is in one of them. */
export interface WrittenMembers {
  readonly members: Map<string, Ast.Node[]>;
  readonly lazy: Map<string, Lazy<Value>>;
}

/**
 * Adds the members of `spread`, the value of the expression spread, to those written before it. One the spread always has
 * replaces what was written; one it may not have (`flag && { todo }`, `todo?: Todo`) is either of the two.
 */
export function spreadOver(mod: ModuleAnalysis, written: WrittenMembers, expression: Ast.Node, spread: Value): void {
  const { members, lazy } = written;
  for (const name of [...members.keys(), ...lazy.keys()]) {
    if (spread.members?.has(name) || spread.lazy?.has(name)) continue;
    const given = givenUnder(mod, expression, spread, name);
    if (!given) continue;
    const always = alwaysHas(mod, expression, name);
    // A field of the data spread: read from the data, as any other of its fields.
    if (always && spread.targets.length) {
      members.delete(name);
      lazy.delete(name);
    } else put(mod, written, name, given, !always);
  }
  for (const [name, nodes] of spread.members ?? []) {
    const before = members.get(name);
    const either = (before || lazy.has(name)) && !alwaysHas(mod, expression, name);
    if (either && before) members.set(name, [...before, ...nodes]);
    else if (either) put(mod, written, name, () => union(mod, nodes), true);
    else {
      lazy.delete(name);
      members.set(name, [...nodes]);
    }
  }
  for (const [name, get] of spread.lazy ?? []) {
    put(mod, written, name, get, (members.has(name) || lazy.has(name)) && !alwaysHas(mod, expression, name));
  }
}

function put(mod: ModuleAnalysis, { members, lazy }: WrittenMembers, name: string, get: () => Value, either: boolean): void {
  const nodes = members.get(name);
  const before = nodes ? () => union(mod, nodes) : lazy.get(name);
  lazy.set(name, lazyValue(either && before ? () => mergeLost(mod, [before(), get()]) : get));
  members.delete(name);
}

/** The object types a type may be, each alternative of a `?:` or `&&` on its own: a name only one of them has is no member of the whole. */
export function alternatives(mod: ModuleAnalysis, type: Sync.Type): readonly Sync.Type[] {
  const { TypeFlags } = mod.host.backend.sync;
  return type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => member.flags & (TypeFlags.Object | TypeFlags.Intersection)) : [type];
}

/** Whether a spread always writes a member: its type has it, not as an optional one and not for some of what it may be. */
function alwaysHas(mod: ModuleAnalysis, expression: Ast.Node, name: string): boolean {
  const { TypeFlags, SymbolFlags } = mod.host.backend.sync;
  const type = typeAt(mod, expression);
  // (Each alternative on its own: the checker says a member only one of two literals has, `flag ? { todo } : {}`, is there in both.)
  return (type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]).every((member) => {
    const property = member.flags & (TypeFlags.Object | TypeFlags.Intersection) ? mod.facts.propertySymbol(member, name) : undefined;
    return !!property && !(property.flags & SymbolFlags.Optional);
  });
}

/** What a spread that writes no member of this name out may still put there: a field of the data, a member of what a caller passes, or data that is lost. */
function givenUnder(mod: ModuleAnalysis, expression: Ast.Node, spread: Value, name: string): (() => Value) | undefined {
  const { targets, param } = spread;
  // (An object the compiler sees whole, without this member.)
  if (!targets.length && !param && !spread.why && !spread.open && (spread.members || spread.lazy)) return undefined;
  const parts = alternatives(mod, typeAt(mod, expression));
  const owner = parts.find((type) => mod.facts.propertySymbol(type, name));
  // A record of the data (`{ first, ...byId }`): any name may be one of its keys.
  if (!owner) return targets.length && parts.some((type) => mod.checker.getIndexInfosOfType(type).length) ? () => ({ targets }) : undefined;
  if (targets.length) {
    const field = mod.facts.propertySymbol(owner, name)!.declarations.some((handle) => handle.path === mod.host.generatedPath);
    return field ? () => memberOf(mod, { targets }, name, expression, undefined) : undefined;
  }
  const type = mod.facts.propertyType(owner, name);
  const carried = !!type && mod.facts.carried(type).length > 0;
  if (param) {
    const path = { ...param, path: [...param.path, name] };
    return () => carried ? { targets: slotTarget(mod, path) } : { targets: EMPTY.targets, param: path };
  }
  return carried ? () => memberOf(mod, { ...spread, open: !!spread.open || !spread.why }, name, expression, undefined) : undefined;
}
