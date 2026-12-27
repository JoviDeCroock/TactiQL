/**
 * Data handed to the project at a place typed loosely (`unknown`, `object`, `{ todo: unknown }`): followed into the
 * body, or said where it leaves.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { CALL_DEPTH, checkBody, type Effects, type GenericFn } from '../generic-effects.ts';
import { holderStarts } from '../loose-flows.ts';
import { keyOf } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { skipOuter } from '../syntax-helpers.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { typeAt } from '../checker-access.ts';
import { holdsInMembers, listItem } from '../spreads/handed-functions.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { resolve } from '../resolution/traced-values.ts';
import { heldTypenames } from '../resolution/loose-values.ts';
import { usesOf } from '../argument-sites.ts';
import { isConstName } from '../bindings/assignments.ts';
import { bodyRelations } from './generic-summaries.ts';
import { looseRelations } from './loose-uses.ts';

/**
 * The schema types of data a value typed loosely (see `looselyTyped`) holds where it is handed: through a cast
 * (`todo as unknown`), or what it resolves to (a const of the data annotated `unknown[]`). Empty for anything else.
 */
export function looseData(mod: ModuleAnalysis, expression: Ast.Node): readonly string[] {
  // (Asked of every value handed anywhere: what the syntax rules out first, then what the type's flags do.)
  const inner = skipOuter(mod, expression);
  const named = inner.kind === mod.kind.Identifier || inner.kind === mod.kind.PropertyAccessExpression;
  if (inner === expression && !named) return [];
  const { TypeFlags } = mod.host.backend.sync;
  const own = withoutNullish(mod, typeAt(mod, expression));
  if (!(own.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.Object))) return [];
  const item = !looselyTyped(mod, own) && mod.facts.isList(own) ? listItem(mod, own) : undefined;
  if (!looselyTyped(mod, own) && !(item && looselyTyped(mod, item))) return [];
  if (inner !== expression) {
    const carried = carriedAt(mod, inner);
    if (carried.length) return carried;
  }
  if (!named) return [];
  return [...new Set(resolve(mod, expression).targets.map((target) => target.set.type))];
}

/**
 * Whether a place's type says nothing of the fields of what it holds, so a function or component of the project that
 * takes data there decides by what it does with it (see loose-flows.ts): `unknown`, `object`, `{}`, an object of any keys
 * whose values are such (`Record<string, unknown>`), also beside `null` or `undefined`. Not `any` (TACTIQL1160's), nor a
 * type parameter (a generic helper's, `followGeneric`).
 */
export function looselyTyped(mod: ModuleAnalysis, type: Sync.Type, depth = 0): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const own = withoutNullish(mod, type);
  if (own.flags & (TypeFlags.Any | TypeFlags.TypeParameter)) return false;
  if (own.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true;
  if (!(own.flags & TypeFlags.Object) || depth > 3 || mod.facts.isList(own) || mod.facts.callSignaturesOf(own).length) return false;
  if (mod.checker.getPropertiesOfType(own).length || mod.facts.direct(own).length) return false;
  return mod.checker.getIndexInfosOfType(own).every((info) => looselyTyped(mod, info.valueType, depth + 1));
}

/**
 * Where schema data a value of type `given` holds sits at a place typed loosely in `own` (see `looselyTyped`): by the
 * members down to it, and whether the data there is a list. `deep` where the data sits below a list's items whose own
 * type is loose there, which the walk does not start from.
 */
export function loosePlaces(mod: ModuleAnalysis, given: Sync.Type, own: Sync.Type, path: readonly string[], depth: number): { path: string[]; items: boolean }[] | 'deep' {
  const row = withoutNullish(mod, given);
  const mine = withoutNullish(mod, own);
  if (depth > 4) return [];
  const list = mod.facts.isList(row) && !mod.checker.isTupleType(row);
  const item = list ? listItem(mod, row) : undefined;
  const direct = mod.facts.direct(row).length > 0 || (!!item && mod.facts.direct(withoutNullish(mod, item)).length > 0);
  if (looselyTyped(mod, mine)) return direct ? [{ path: [...path], items: list }] : heldTypenames(mod, row).length ? 'deep' : [];
  if (direct && !list) return [];
  if (list) {
    const ownItem = listItem(mod, mine);
    if (!item || !ownItem) return [];
    if (mod.facts.direct(withoutNullish(mod, item)).length) return looselyTyped(mod, ownItem) ? [{ path: [...path], items: true }] : [];
    const below = loosePlaces(mod, item, ownItem, [], depth + 1);
    return below === 'deep' || below.length ? 'deep' : [];
  }
  if (!holdsInMembers(mod, row)) return [];
  const found: { path: string[]; items: boolean }[] = [];
  for (const property of mod.checker.getPropertiesOfType(row)) {
    const at = mod.facts.propertyType(row, property.name);
    const typed = mod.facts.propertyType(mine, property.name);
    if (!at || !typed || !heldTypenames(mod, at).length) continue;
    const below = loosePlaces(mod, at, typed, [...path, property.name], depth + 1);
    if (below === 'deep') return below;
    found.push(...below);
  }
  return found;
}

/** For `bodyRelations`' callee: whether `fn` takes data handed at parameter `index` (a list of it: `list`) typed loosely or any. */
export function loosePlace(mod: ModuleAnalysis, fn: FnNode, index: number, list: boolean): boolean {
  if (narrows(mod, fn)) return false;
  const parameter = fn.parameters[index];
  if (!parameter || parameter.dotDotDotToken || parameter.name.kind !== mod.kind.Identifier) return false;
  const own = withoutNullish(mod, typeAt(mod, parameter));
  const says = (type: Sync.Type) => !(type.flags & mod.host.backend.sync.TypeFlags.Any) && !looselyTyped(mod, type);
  if (!says(own)) return true;
  const item = list ? listItem(mod, own) : undefined;
  return !!item && !says(item);
}

/**
 * Whether a function is a type guard or an assertion (`isUser(x: unknown): x is User`): what it says of the value
 * narrows it where it is called, which is followed there (an inline fragment, TACTIQL1160 for one that narrows to any).
 */
export function narrows(mod: ModuleAnalysis, fn: FnNode): boolean {
  return (fn as { type?: Ast.Node }).type?.kind === mod.kind.TypePredicate;
}

/** `looseEffects`, asked of the module `fn` is in. */
export function looseEffectsOf(mod: ModuleAnalysis, fn: FnNode, index: number, path: readonly string[], items: boolean, depth: number): Effects | undefined {
  return fn.getSourceFile().fileName === mod.file ? looseEffects(mod, fn, index, path, items, depth) : mod.host.looseEffectsFor(fn, index, path, items, depth);
}

/**
 * What a function of this module does with schema data at parameter `index`, down `path`, typed loosely there (`items`:
 * a list of the data), as `checkBody` finds it with `LooseRelations` (see loose-flows.ts). Kept per function and place.
 */
export function looseEffects(mod: ModuleAnalysis, fn: FnNode, index: number, path: readonly string[], items: boolean, depth: number): Effects | undefined {
  const id = `${keyOf(fn)}:${index}:${path.join('.')}:${items}`;
  const known = mod.looseSummaries.get(id);
  // As in `genericEffects`: past the depth said where a walk that met no kept summary says it.
  if (depth > CALL_DEPTH) {
    return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it hands the data on through more functions than the compiler follows', kind: 'unfollowed', capped: true }] };
  }
  if (known === null) return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it calls itself with the data', kind: 'unfollowed' }], recursive: fn };
  if (known && depth + (known.height ?? 0) <= CALL_DEPTH) return known;
  if (!fn.body) return undefined;
  mod.looseSummaries.set(id, null);
  const role = items ? 'list' : 'item';
  const parameter = fn.parameters[index];
  const found = path.length || parameter?.name.kind !== mod.kind.Identifier
    ? holderStarts(fn as GenericFn, index, path, role, { kind: mod.kind, uses: (name) => usesOf(mod, name), isConst: (name) => isConstName(mod, name) })
    : undefined;
  let height = 0;
  const effects = checkBody(fn as GenericFn, bodyRelations(mod, fn, depth,
    (node) => looselyTyped(mod, typeAt(mod, node)), (each) => height = Math.max(height, each), looseRelations(mod, depth)),
    { index, items, ...(found ? { starts: found.starts } : {}) });
  const all = found?.unfollowed
    ? { ...effects, unresolved: [...effects.unresolved, { at: found.unfollowed, why: 'it takes apart the object that holds the data where the compiler does not follow it', kind: 'unfollowed' as const }] }
    : effects;
  if (all.unresolved.some((each) => each.capped)) {
    if (known) mod.looseSummaries.set(id, known);
    else mod.looseSummaries.delete(id);
    return all;
  }
  const kept = { ...all, height, handsHolder: !!found?.starts.some((start) => start.role === 'box') };
  mod.looseSummaries.set(id, kept);
  return kept;
}

