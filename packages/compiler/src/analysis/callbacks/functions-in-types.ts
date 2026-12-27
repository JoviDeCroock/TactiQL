/** The functions a value may hold, by its type alone: what tells a table of columns from the rows shown in it. */
import type { Sync } from '../../checker/backend.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isExternalPath } from '../builtins.ts';
import { listItemTypes, unionMembers } from '../packages/row-types.ts';
import { withoutNullish } from './expected-types.ts';

/** How far below a value `signaturesIn` looks: `{ columns: ColumnDef<Row>[] }`. */
const FUNCTIONS_DEPTH = 3;

/** The signatures of the functions in a value of a type, asked once for each type. */
export function signaturesIn(mod: ModuleAnalysis, given: Sync.Type): readonly Sync.Signature[] {
  const known = mod.facts.signaturesIn.get(given.id);
  if (known) return known;
  const { TypeFlags, SymbolFlags } = mod.host.backend.sync;
  const found: Sync.Signature[] = [];
  const met = new Set<number>();
  let level: Sync.Type[] = [given];
  for (let depth = 0; depth <= FUNCTIONS_DEPTH && level.length; depth++) {
    // (A list, and what is in it, is one level.)
    const objects: Sync.Type[] = [];
    const queue = unionMembers(mod, level);
    if (queue.length > 1) mod.facts.prefetchInputs(queue);
    for (const each of queue) {
      if (met.has(each.id) || !(each.flags & (TypeFlags.Object | TypeFlags.Intersection))) continue;
      met.add(each.id);
      if (mod.facts.isList(each)) queue.push(...unionMembers(mod, listItemTypes(mod, each)));
      else {
        const signatures = mod.facts.callSignaturesOf(each);
        if (signatures.length) found.push(...signatures);
        else if (!mod.facts.direct(each).length) objects.push(each);
      }
    }
    level = objects.flatMap((each) => {
      const named = each.getSymbol();
      const foreign = !!named?.declarations.length && named.declarations.every((declaration) => isExternalPath(declaration.path));
      const given = foreign ? mod.facts.typeArguments(each) : [];
      // (An event, an element, a router of a library: one that is not generic names no type of the project.)
      if (foreign && named.flags & (SymbolFlags.Interface | SymbolFlags.Class) && !given.length) return [];
      const properties = mod.checker.getPropertiesOfType(each).filter((property) => !foreign || !(property.flags & SymbolFlags.Method));
      const types = properties.length > 60 ? [] : mod.facts.typesOfSymbols(properties);
      // `Record<string, (row: Row) => string>`, `Map<string, ...>`
      return [...types, ...given, ...(properties.length ? [] : mod.checker.getIndexInfosOfType(each).map((info) => info.valueType))];
    });
  }
  mod.facts.signaturesIn.set(given.id, found);
  return found;
}

/** Whether a value of a type may be a function or hold one, as far as its type says: also where that says nothing. */
export function mayHoldFunctions(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  return unionMembers(mod, [withoutNullish(mod, type)]).some((each) =>
    (each.flags & (TypeFlags.Object | TypeFlags.Intersection) ? signaturesIn(mod, each).length > 0 : !!(each.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.Instantiable))));
}
