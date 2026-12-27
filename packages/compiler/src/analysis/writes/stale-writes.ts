/**
 * The write rule: a condition or an argument computed at the start of a query, read again after something may have
 * written it.
 */
import type { FnNode, OperationMeta, Place, StaleWrite, WriteRule } from '../analysis-types.ts';
import type { Ast } from '../../checker/backend.ts';
import type { PropertyNames } from '../../checker/facts.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { referencesIn } from '../fragment-arguments.ts';
import { namesRead, overlap, readRoots } from '../places/field-sites.ts';
import { windowSites } from '../places/run-order.ts';
import { inWindow, namesInside, partialWrite, pathWritten, readOnce, sitePlace } from './write-window.ts';
import { isFunctionLiteral, literalKey, skipOuter, textOf } from '../syntax-helpers.ts';
import { placeOf } from '../places/storage.ts';
import { isSignalMember, signalRead } from '../returns/settled-bindings.ts';
import { declarationOf, nameNodeOf, typeAt } from '../checker-access.ts';
import { mayBeObject } from '../places/defaults.ts';
import { isConstName } from '../bindings/assignments.ts';
import { differs } from '../places/aliases.ts';
import { opaqueCall } from './opaque-calls.ts';

// ---------------------------------------------------------------------------
// The write rule. An argument is computed where the query starts. A write between
// that and the read that the compiler can see lands on the very value read is an
// error (must-alias); what it cannot see, the development check catches at the read.
// A guard is widened by any write that may reach it (may-alias), never rejected.
// ---------------------------------------------------------------------------

/**
 * A write that changes, between the start of the query and the read, what a hoisted
 * expression reads. For an argument (see `argumentWrite`): a write the compiler can
 * see lands on the value read, or on the way to it. For a guard (see `guardWrite`): a
 * write that may, which widens the guard. Writes count after the query starts in the
 * function that starts it, in a function made there that may run before the read,
 * and in what calls there run (see `inWindow`).
 */
export function writtenAfter(mod: ModuleAnalysis, expression: Ast.Node, meta: OperationMeta, rule: WriteRule): StaleWrite | undefined {
  const key = `${keyOf(expression)}@${meta.callStart}:${rule}${meta.render ? ':render' : ''}`;
  const known = mod.staleWrites.get(key);
  if (known !== undefined) return known ?? undefined;
  let found: StaleWrite | undefined;
  for (const reference of referencesIn(mod, expression)) {
    found = rule === 'argument' ? argumentWrite(mod, reference, meta) : guardWrite(mod, reference, meta);
    if (found) break;
  }
  mod.staleWrites.set(key, found ?? null);
  return found;
}

/**
 * A write the compiler can see lands on what an argument reads (must-alias): at the
 * same place (see `placeOf`), on a property on the way to the value read, or inside
 * it. A write to another object, or to one the compiler cannot name, is not: the
 * development check compares the value at the read with the one sent.
 */
function argumentWrite(mod: ModuleAnalysis, reference: Ast.Node, meta: OperationMeta): StaleWrite | undefined {
  return writeOf(mod, reference, reference, meta) ?? computedWrite(mod, reference, reference, meta, new Set());
}

/**
 * A write in the window of `reference` that lands on what `target` reads: `reference`
 * itself, or a signal a computed read there is computed from (see `computedWrite`).
 */
function writeOf(mod: ModuleAnalysis, target: Ast.Node, reference: Ast.Node, meta: OperationMeta): StaleWrite | undefined {
  // A value with no property on the way or inside (a number) no field write changes. Known of most from the type alone,
  // before the writes are searched for, which can go on to every caller.
  const value = skipOuter(mod, target);
  const { PropertyAccessExpression, ElementAccessExpression } = mod.kind;
  if (value.kind !== PropertyAccessExpression && value.kind !== ElementAccessExpression && !mayBeObject(mod, typeAt(mod, value))) return undefined;
  // Most functions write nothing after the query starts: then neither what the value holds nor where it is matters.
  const sites = windowSites(mod, readRoots(mod, target), meta.boundary).filter((site) => !site.binding && !site.assumed);
  if (!sites.length) return undefined;
  const names = namesRead(mod, target);
  if (!names.names.size && !names.index && !names.any) return undefined;
  const deep = readPlace(mod, target);
  // Where the read starts, before members of a literal are followed (`filter.limit` of
  // `const filter = { limit: size }` is the slot of the literal, which `filter.limit++`
  // writes, as well as what `size` holds): a write's place is found the same way.
  const shallow = slotPlace(mod, target);
  const places = [deep, shallow].filter((place, index, all): place is Place =>
    !!place && all.findIndex((other) => other?.root === place.root && other.path.join('\0') === place.path.join('\0')) === index);
  if (!places.length) return undefined;
  const once = readOnce(mod, reference, meta);
  let inside: PropertyNames | undefined;
  for (const site of sites) {
    const written = sitePlace(mod, site);
    const read = written && places.find((place) => place.root === written.root);
    if (!written || !read) continue;
    const name = pathWritten(mod, written.path, site.names, read.path, () => (inside ??= namesInside(mod, target)));
    if (name === undefined || !inWindow(mod, site, reference, meta, once, 'argument')) continue;
    // Some elements only (`rows[index]`, a write under a condition in a callback of
    // `map`): maybe not the one read, which the development check compares at the read.
    const shared = Math.min(written.path.length, read.path.length);
    if (written.path.slice(0, shared).some((step, index) => step === '*' || read.path[index] === '*') && partialWrite(mod, site)) continue;
    return { reference, site, name, ...(same(target, reference) ? {} : { through: target }) };
  }
  return undefined;
}

/**
 * The place of a property read (`filter.limit`, `filter['opts'].limit`) at the object its
 * chain starts from, found as a write's receiver is (see `sitePlace`): the members of a
 * literal on the way are not followed to what they were made with.
 */
function slotPlace(mod: ModuleAnalysis, reference: Ast.Node): Place | undefined {
  const k = mod.kind;
  const path: string[] = [];
  let node = skipOuter(mod, reference);
  while (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
    path.unshift(node.kind === k.PropertyAccessExpression
      ? (node as Ast.PropertyAccessExpression).name.text
      : literalKey(mod, (node as Ast.ElementAccessExpression).argumentExpression) ?? '*');
    node = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
  }
  if (!path.length) return undefined;
  const base = placeOf(mod, node);
  return base && { root: base.root, path: [...base.path, ...path] };
}

/** The place a reference reads; for `count.peek()`, the signal's `value`, which it returns. */
export function readPlace(mod: ModuleAnalysis, reference: Ast.Node): Place | undefined {
  const node = skipOuter(mod, reference);
  if (node.kind === mod.kind.PropertyAccessExpression && node.parent?.kind === mod.kind.CallExpression && signalRead(mod, node.parent)) {
    return placeOf(mod, (node as Ast.PropertyAccessExpression).expression, ['value']);
  }
  return placeOf(mod, reference);
}

/**
 * A write that lands on a signal a computed signal read by `target` is computed from:
 * `const total = computed(() => a.value + b.value)`, then `a.value = 6` before the read
 * of `total.value` changes what it reads (must-alias, through the computed's body, and
 * through computeds it reads in turn). Only where the body is in sight: a computed made
 * out of sight is the development check's, which compares the value at the read.
 */
function computedWrite(mod: ModuleAnalysis, reference: Ast.Node, target: Ast.Node, meta: OperationMeta, seen: Set<string>): StaleWrite | undefined {
  const body = computedBody(mod, target);
  if (!body || seen.has(keyOf(body)) || seen.size > 16) return undefined;
  seen.add(keyOf(body));
  for (const dependency of referencesIn(mod, body)) {
    const found = writeOf(mod, dependency, reference, meta) ?? computedWrite(mod, reference, dependency, meta, seen);
    if (found) return found;
  }
  return undefined;
}

/**
 * The body of the computed signal a read is of (`total.value`, `total.peek()` with
 * `const total = computed(() => ...)` or `useComputed(() => ...)`, in sight), or undefined.
 */
function computedBody(mod: ModuleAnalysis, read: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, read);
  if (node.kind !== k.PropertyAccessExpression || !isSignalMember(mod, (node as Ast.PropertyAccessExpression).name)) return undefined;
  const receiver = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
  if (receiver.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, receiver);
  if (!declaration || declaration.kind !== k.VariableDeclaration) return undefined;
  const variable = declaration as Ast.VariableDeclaration;
  if (variable.name.kind !== k.Identifier || !isConstName(mod, variable.name) || !variable.initializer) return undefined;
  const call = skipOuter(mod, variable.initializer);
  if (call.kind !== k.CallExpression) return undefined;
  const callee = nameNodeOf(mod, (call as Ast.CallExpression).expression);
  if (!callee || (textOf(mod, callee) !== 'computed' && textOf(mod, callee) !== 'useComputed')) return undefined;
  const fn = (call as Ast.CallExpression).arguments[0];
  const literal = fn && skipOuter(mod, fn);
  return literal && isFunctionLiteral(mod, literal) ? (literal as FnNode).body : undefined;
}

/**
 * A write that may change what a guard reads (may-alias): a property with a name the
 * read depends on, on an object the compiler cannot prove is another (see `differs`).
 * How the two came to share an object does not matter, only the name.
 */
function guardWrite(mod: ModuleAnalysis, reference: Ast.Node, meta: OperationMeta): StaleWrite | undefined {
  const read = namesRead(mod, reference);
  if (!read.names.size && !read.index && !read.any) return undefined;
  const roots = readRoots(mod, reference);
  const once = readOnce(mod, reference, meta);
  for (const site of windowSites(mod, roots, meta.boundary)) {
    if (site.binding) continue;
    const name = overlap(mod, site.names, read);
    if (name === undefined || !inWindow(mod, site, reference, meta, once, 'guard')) continue;
    if (site.receiver && differs(mod, site.receiver, site.path ?? [], { roots, at: site.site, boundary: meta.boundary, start: meta.callStart })) continue;
    return { reference, site, name };
  }
  return opaqueCall(mod, reference, meta, roots, once);
}

