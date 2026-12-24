/**
 * Data handed to the project at a place typed loosely (`unknown`, `object`, `{ todo: unknown }`): followed into the
 * body, or said where it leaves.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { CALL_DEPTH, checkBody, type Effects, type GenericFn, type LooseRelations, type Relations } from '../generic-effects.ts';
import { holderStarts } from '../loose-flows.ts';
import { keyOf } from '../../shared/node-keys.ts';
import { Consumers } from '../returns/consumers.ts';

export abstract class LoosePlaces extends Consumers {
  /** `looseEffects` by function, parameter, path and whether the data is a list; null while it is being walked. */
  private looseSummaries = new Map<string, Effects | null>();
  /** The item type of a list that is not a tuple (`Todo[]`, `readonly unknown[]`), else undefined (in `HandedFunctions`). */
  protected abstract listItem(type: Sync.Type): Sync.Type | undefined;
  /** What `checkBody` asks of the analyzer, for a walk of `fn` `depth` calls deep (in `GenericSummaries`). */
  protected abstract bodyRelations(fn: FnNode, depth: number, isItem: (node: Ast.Node) => boolean, grew: (height: number) => void, loose?: LooseRelations): Relations;
  /** What the walk of data typed loosely asks about the code it is handed to (see `LooseRelations`) (in `LooseUses`). */
  protected abstract looseRelations(depth: number): LooseRelations;

  /**
   * The schema types of data a value typed loosely (see `looselyTyped`) holds where it is handed: through a cast
   * (`todo as unknown`), or what it resolves to (a const of the data annotated `unknown[]`). Empty for anything else.
   */
  protected looseData(expression: Ast.Node): readonly string[] {
    // (Asked of every value handed anywhere: what the syntax rules out first, then what the type's flags do.)
    const inner = this.skipOuter(expression);
    const named = inner.kind === this.kind.Identifier || inner.kind === this.kind.PropertyAccessExpression;
    if (inner === expression && !named) return [];
    const { TypeFlags } = this.host.backend.sync;
    const own = this.withoutNullish(this.typeAt(expression));
    if (!(own.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.Object))) return [];
    const item = !this.looselyTyped(own) && this.facts.isList(own) ? this.listItem(own) : undefined;
    if (!this.looselyTyped(own) && !(item && this.looselyTyped(item))) return [];
    if (inner !== expression) {
      const carried = this.carriedAt(inner);
      if (carried.length) return carried;
    }
    if (!named) return [];
    return [...new Set(this.resolve(expression).targets.map((target) => target.set.type))];
  }

  /**
   * Whether a place's type says nothing of the fields of what it holds, so a function or component of the project that
   * takes data there decides by what it does with it (see loose-flows.ts): `unknown`, `object`, `{}`, an object of any keys
   * whose values are such (`Record<string, unknown>`), also beside `null` or `undefined`. Not `any` (TACTIQL1160's), nor a
   * type parameter (a generic helper's, `followGeneric`).
   */
  protected looselyTyped(type: Sync.Type, depth = 0): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const own = this.withoutNullish(type);
    if (own.flags & (TypeFlags.Any | TypeFlags.TypeParameter)) return false;
    if (own.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true;
    if (!(own.flags & TypeFlags.Object) || depth > 3 || this.facts.isList(own) || this.facts.callSignaturesOf(own).length) return false;
    if (this.checker.getPropertiesOfType(own).length || this.facts.direct(own).length) return false;
    return this.checker.getIndexInfosOfType(own).every((info) => this.looselyTyped(info.valueType, depth + 1));
  }

  /**
   * Where schema data a value of type `given` holds sits at a place typed loosely in `own` (see `looselyTyped`): by the
   * members down to it, and whether the data there is a list. `deep` where the data sits below a list's items whose own
   * type is loose there, which the walk does not start from.
   */
  protected loosePlaces(given: Sync.Type, own: Sync.Type, path: readonly string[], depth: number): { path: string[]; items: boolean }[] | 'deep' {
    const row = this.withoutNullish(given);
    const mine = this.withoutNullish(own);
    if (depth > 4) return [];
    const list = this.facts.isList(row) && !this.checker.isTupleType(row);
    const item = list ? this.listItem(row) : undefined;
    const direct = this.facts.direct(row).length > 0 || (!!item && this.facts.direct(this.withoutNullish(item)).length > 0);
    if (this.looselyTyped(mine)) return direct ? [{ path: [...path], items: list }] : this.heldTypenames(row).length ? 'deep' : [];
    if (direct && !list) return [];
    if (list) {
      const ownItem = this.listItem(mine);
      if (!item || !ownItem) return [];
      if (this.facts.direct(this.withoutNullish(item)).length) return this.looselyTyped(ownItem) ? [{ path: [...path], items: true }] : [];
      const below = this.loosePlaces(item, ownItem, [], depth + 1);
      return below === 'deep' || below.length ? 'deep' : [];
    }
    if (!this.holdsInMembers(row)) return [];
    const found: { path: string[]; items: boolean }[] = [];
    for (const property of this.checker.getPropertiesOfType(row)) {
      const at = this.facts.propertyType(row, property.name);
      const typed = this.facts.propertyType(mine, property.name);
      if (!at || !typed || !this.heldTypenames(at).length) continue;
      const below = this.loosePlaces(at, typed, [...path, property.name], depth + 1);
      if (below === 'deep') return below;
      found.push(...below);
    }
    return found;
  }

  /** For `bodyRelations`' callee: whether `fn` takes data handed at parameter `index` (a list of it: `list`) typed loosely. */
  protected loosePlace(fn: FnNode, index: number, list: boolean): boolean {
    if (this.narrows(fn)) return false;
    const parameter = fn.parameters[index];
    if (!parameter || parameter.dotDotDotToken || parameter.name.kind !== this.kind.Identifier) return false;
    const own = this.withoutNullish(this.typeAt(parameter));
    if (this.looselyTyped(own)) return true;
    const item = list ? this.listItem(own) : undefined;
    return !!item && this.looselyTyped(item);
  }

  /**
   * Whether a function is a type guard or an assertion (`isUser(x: unknown): x is User`): what it says of the value
   * narrows it where it is called, which is followed there (an inline fragment, TACTIQL1160 for one that narrows to any).
   */
  protected narrows(fn: FnNode): boolean {
    return (fn as { type?: Ast.Node }).type?.kind === this.kind.TypePredicate;
  }

  /** `looseEffects`, asked of the module `fn` is in. */
  protected looseEffectsOf(fn: FnNode, index: number, path: readonly string[], items: boolean, depth: number): Effects | undefined {
    return fn.getSourceFile().fileName === this.file ? this.looseEffects(fn, index, path, items, depth) : this.host.looseEffectsFor(fn, index, path, items, depth);
  }

  /**
   * What a function of this module does with schema data at parameter `index`, down `path`, typed loosely there (`items`:
   * a list of the data), as `checkBody` finds it with `LooseRelations` (see loose-flows.ts). Kept per function and place.
   */
  looseEffects(fn: FnNode, index: number, path: readonly string[], items: boolean, depth: number): Effects | undefined {
    const id = `${keyOf(fn)}:${index}:${path.join('.')}:${items}`;
    const known = this.looseSummaries.get(id);
    // As in `genericEffects`: past the depth said where a walk that met no kept summary says it.
    if (depth > CALL_DEPTH) {
      return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it hands the data on through more functions than the compiler follows', kind: 'unfollowed', capped: true }] };
    }
    if (known === null) return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it calls itself with the data', kind: 'unfollowed' }], recursive: fn };
    if (known && depth + (known.height ?? 0) <= CALL_DEPTH) return known;
    if (!fn.body) return undefined;
    this.looseSummaries.set(id, null);
    const role = items ? 'list' : 'item';
    const parameter = fn.parameters[index];
    const found = path.length || parameter?.name.kind !== this.kind.Identifier
      ? holderStarts(fn as GenericFn, index, path, role, { kind: this.kind, uses: (name) => this.usesOf(name), isConst: (name) => this.isConstName(name) })
      : undefined;
    let height = 0;
    const effects = checkBody(fn as GenericFn, this.bodyRelations(fn, depth,
      (node) => this.looselyTyped(this.typeAt(node)), (each) => height = Math.max(height, each), this.looseRelations(depth)),
      { index, items, ...(found ? { starts: found.starts } : {}) });
    const all = found?.unfollowed
      ? { ...effects, unresolved: [...effects.unresolved, { at: found.unfollowed, why: 'it takes apart the object that holds the data where the compiler does not follow it', kind: 'unfollowed' as const }] }
      : effects;
    if (all.unresolved.some((each) => each.capped)) {
      if (known) this.looseSummaries.set(id, known);
      else this.looseSummaries.delete(id);
      return all;
    }
    const kept = { ...all, height };
    this.looseSummaries.set(id, kept);
    return kept;
  }
}
