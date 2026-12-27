/**
 * Calls of one subscription field with the same arguments in one function share an operation
 * (see `shareSubscriptions`): what each call selects goes into the first call's
 * selection, so the calls send one document with one set of variables, which urql runs as one
 * stream. These are the checks on the selections and the merge itself; which calls are the same
 * is the analysis' to say.
 */
import { printArguments } from '../../shared/print.ts';
import type { PassedValues, SelectionSet, SpreadNode } from '../../ir.ts';

/**
 * Whether a call's selection can go into another call's: nothing in it depends on where the
 * call is. A condition becomes an `@include` variable computed at the call, a value a component
 * is handed (`<Row size={size} />`) a variable computed at the call too, and a feed's first page
 * is read by its own operation: each of those stays with a call of its own.
 */
export function placeFree(set: SelectionSet): boolean {
  for (const field of set.fields.values()) {
    if (field.cond !== null || field.firstPageOf || field.whole || field.perSet) return false;
    if (field.set && !placeFree(field.set)) return false;
  }
  for (const inline of set.inline.values()) if (!placeFree(inline)) return false;
  for (const spread of set.spreads.values()) {
    if (spread.cond !== null || spread.defer !== undefined || !placeFreeValues(spread.passed)) return false;
  }
  return true;
}

/** Values a spread passes that no call computes: literals, values not known (an error where the fragment reads one), ambient values. */
function placeFreeValues(passed: PassedValues): boolean {
  for (const value of passed.values.values()) {
    if (value.kind !== 'literal' && value.kind !== 'unknown' && value.kind !== 'ambient') return false;
  }
  return true;
}

/** Whether two selections give one response key two meanings (another field, other arguments, an object and a scalar). */
export function selectionsClash(a: SelectionSet, b: SelectionSet): boolean {
  for (const [key, field] of b.fields) {
    const other = a.fields.get(key);
    if (!other) continue;
    if (other.name !== field.name || printArguments(other.args) !== printArguments(field.args) || !other.set !== !field.set) return true;
    if (other.set && field.set && selectionsClash(other.set, field.set)) return true;
  }
  for (const [type, inline] of b.inline) {
    const other = a.inline.get(type);
    if (other && selectionsClash(other, inline)) return true;
  }
  return false;
}

/**
 * Puts what `from` selects into `into`. Nodes `into` lacks are taken over as they are; a spread
 * both have (one fragment passed the same values) keeps every place it is spread from.
 */
export function mergeSelections(into: SelectionSet, from: SelectionSet): void {
  for (const [key, field] of from.fields) {
    const other = into.fields.get(key);
    if (!other) into.fields.set(key, field);
    else {
      other.note ??= field.note;
      if (other.set && field.set) mergeSelections(other.set, field.set);
    }
  }
  for (const [type, inline] of from.inline) {
    const other = into.inline.get(type);
    if (!other) into.inline.set(type, inline);
    else mergeSelections(other, inline);
  }
  for (const [key, spread] of from.spreads) {
    const other = into.spreads.get(key);
    if (!other) into.spreads.set(key, spread);
    else mergeSpread(other, spread);
  }
}

/** A spread of the same fragment with the same values from two calls: one spread, with the places of both. */
function mergeSpread(into: SpreadNode, from: SpreadNode): void {
  const elements = [...new Set([...(into.elements ?? []), ...(from.elements ?? [])])];
  if (elements.length) into.elements = elements;
  const sites = [...(into.sites ?? [])];
  for (const site of [{ start: from.start, end: from.end }, ...(from.sites ?? [])]) {
    if (site.start !== into.start && !sites.some((other) => other.start === site.start)) sites.push(site);
  }
  if (sites.length) into.sites = sites;
  into.through ??= from.through;
  // A spread either call reads through for sure is not one that may select nothing.
  if (!from.optional) delete into.optional;
  if (from.late) into.late = true;
  const providers = (from.providers ?? []).filter((provider) => !into.providers?.some((other) => other.start === provider.start));
  if (providers.length) into.providers = [...(into.providers ?? []), ...providers];
  const writes = (from.writes ?? []).filter((write) => !into.writes?.some((other) => other.start === write.start && other.file === write.file));
  if (writes.length) into.writes = [...(into.writes ?? []), ...writes];
}
