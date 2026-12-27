/**
 * An object that holds schema data (`{ todo }`, `wrap(todo)`, a component's props), handed to a function or component of
 * the project at a place typed `unknown`, `object` or `Record<string, unknown>`: `track('opened', { todo })`. The place says
 * nothing of the data, so the body decides, walked from the member the data is at, as for the data itself (`followLoose`).
 */
import type { Input, SinkContext, Value } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { typeAt } from '../checker-access.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { memberOf } from '../resolution/member-types.ts';
import { isMockValue } from '../resolution/written-objects.ts';
import { resolve } from '../resolution/traced-values.ts';
import { listItem } from '../spreads/handed-functions.ts';
import { shortText } from '../provenance.ts';
import { isCallLike, reportAt } from '../syntax-helpers.ts';
import { looseEffectsOf, looselyTyped, narrows } from './loose-places.ts';
import { sayLoose } from './loose-uses.ts';
import { heldData, ownMembers } from './row-types.ts';
import { keptLoosely } from './unnamed-members.ts';

interface Held {
  /** The members down to the data, or to the list it is somewhere in. */
  readonly path: readonly string[];
  readonly typenames: readonly string[];
  readonly items: boolean;
  /** Below the items of the list at `path`, where the walk does not start from. */
  readonly below: boolean;
}

/** Where a value of `type` holds data, below the value itself: as deep as a library given it is said to read (`heldData`). */
function placesOf(mod: ModuleAnalysis, type: Sync.Type, path: readonly string[], depth: number): Held[] {
  const own = withoutNullish(mod, type);
  const list = mod.facts.isList(own) && !mod.checker.isTupleType(own);
  const carried = mod.facts.carried(own);
  if (carried.length) {
    const item = list ? listItem(mod, own) : undefined;
    return [{ path, typenames: carried, items: list, below: !!item && !mod.facts.direct(withoutNullish(mod, item)).length }];
  }
  if (depth > 2) return [];
  if (list) {
    const item = listItem(mod, own);
    const typenames = item ? heldData(mod, item, depth + 1) : [];
    return typenames.length ? [{ path, typenames, items: true, below: true }] : [];
  }
  if (!heldData(mod, own, depth).length) return [];
  const { TypeFlags } = mod.host.backend.sync;
  const members = own.flags & TypeFlags.Union ? (own as Sync.UnionOrIntersectionType).getTypes() : [own];
  const names = new Set(members.flatMap((member) => ownMembers(mod, member).map((property) => property.name)));
  return [...names].flatMap((name) => members.flatMap((member) => {
    const at = mod.facts.propertyType(member, name);
    return at ? placesOf(mod, at, [...path, name], depth + 1) : [];
  }));
}

/** A type parameter that says nothing of what it stands for (`say<T>(value: T)`). Such a helper mostly gives the object back, to where it is followed. */
function anyOf(mod: ModuleAnalysis, type: Sync.Type): boolean {
  if (!(type.flags & mod.host.backend.sync.TypeFlags.TypeParameter)) return false;
  const constraint = mod.facts.constraintOf(type);
  return constraint.id === type.id || looselyTyped(mod, constraint);
}

/** Whether a use of a list only puts items into it: `rows.push({ text: 'made up' })` as a statement. */
function fills(mod: ModuleAnalysis, use: Ast.Node): boolean {
  const k = mod.kind;
  const callee = use.kind === k.CallExpression ? (use as Ast.CallExpression).expression : undefined;
  return callee?.kind === k.PropertyAccessExpression && /^(?:push|unshift)$/.test((callee as Ast.PropertyAccessExpression).name.text) && use.parent?.kind === k.ExpressionStatement;
}

/** True when it selected or said something. */
export function followHolder(mod: ModuleAnalysis, input: Input, context: SinkContext): boolean {
  const { fn, node } = context;
  if (!fn?.body || isExternalPath(fn.getSourceFile().fileName) || input.spread || narrows(mod, fn)) return false;
  const call = isCallLike(mod, node);
  const index = call ? input.index : 0;
  const parameter = fn.parameters[index];
  if (!parameter || parameter.dotDotDotToken) return false;
  // Down to where the place's type says nothing: the parameter, or the member of it the input is.
  const steps = [...(input.name !== undefined ? [input.name] : []), ...(input.nested ?? [])];
  let own: Sync.Type | undefined = typeAt(mod, parameter);
  const typed: string[] = [];
  for (const step of steps) {
    if (!own || looselyTyped(mod, own) || anyOf(mod, own)) break;
    own = mod.facts.propertyType(withoutNullish(mod, own), step);
    typed.push(step);
  }
  // (Also a list of such, `rows: readonly unknown[]`, of objects that hold the data.)
  const says = own && mod.facts.isList(withoutNullish(mod, own)) ? listItem(mod, withoutNullish(mod, own)) : own;
  if (!own || !says || !(looselyTyped(mod, says) || anyOf(mod, says))) return false;
  const generic = anyOf(mod, says);
  const given = typeAt(mod, input.expression);
  const places = placesOf(mod, given, [], 0);
  // (The data itself at the place its type names is `followLoose`'s.)
  if (!places.length || (typed.length === steps.length && places.some(({ path, below }) => !path.length && !below)) || isMockValue(mod, input.expression)) return false;
  const value = resolve(mod, input.expression);
  const data = shortText(mod, input.expression);
  const callee = call ? `"${shortText(mod, node.expression)}"` : `<${shortText(mod, node.tagName)}>`;
  const place = typed.length ? (call ? `"${typed.join('.')}" of its argument` : `<${shortText(mod, node.tagName)} ${typed.join('.')}>`)
    : parameter.name.kind === mod.kind.Identifier ? `its parameter "${shortText(mod, parameter.name)}"` : `its argument ${index + 1}`;
  let said = false;
  for (const { path, typenames, items, below } of places) {
    const down = [...steps, ...path];
    const found = looseEffectsOf(mod, fn, index, down, items, 0);
    const effects = found && generic ? { ...found, unresolved: found.unresolved.filter(({ kind }) => kind === 'whole' || kind === 'outside' || kind === 'loose') } : found;
    // (Only put more into, `rows.push(other)`: nothing is read of the data there.)
    if (!effects || (!effects.reads.length && effects.unresolved.every(({ at }) => fills(mod, at)))) continue;
    keptLoosely(mod, input.expression, typenames, fn, index, down, effects);
    const itself = !path.length && !below;
    const lead = `"${data}" ${itself ? 'is' : 'holds'} ${typenames.join(' | ')} data${path.length === 0 ? '' : ` in "${path.join('.')}"`} handed to ${callee} in ${place}, typed ${mod.checker.typeToString(own)}`;
    let at: Value = value;
    for (const step of path) at = memberOf(mod, at, step, input.expression, undefined);
    if (effects.reads.length && (below || !at.targets.length)) {
      reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
        `${lead}, and ${callee} reads it where the compiler does not follow it, so what is read there is not fetched. ` +
          `Type that place with the data's type (${typenames.join(' | ')}), or hand it the fields it needs as plain objects.`,
        { recipe: 'type-with-fields' });
      said = true;
      break;
    }
    const heldList = items && !below;
    if (sayLoose(mod, effects, { expression: input.expression, typenames, targets: at.targets, lead, name: callee, list: heldList, fn,
      ...(call && node.kind === mod.kind.CallExpression ? { call: node, input } : {}) })) {
      said = true;
      // (One error says it of the whole object.)
      if (effects.unresolved.length) break;
    }
  }
  return said;
}
