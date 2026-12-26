/**
 * Conditions around a fragment's reads (`todo.done && <Notes todo={todo} />`): which can be a variable of the query,
 * and which cannot, with the reason.
 */
import type { FnNode, Guard } from '../analysis-types.ts';
import { constant, joinParts, within } from '../analyze-functions.ts';
import type { Ast } from '../../checker/backend.ts';
import { ambientKey, defaultsKey, slotKey, walkSelectionSets, type ArgSlot, type ArgUse, type Condition, type FragmentIR, type OperationIR, type PassedFix, type PassedValue, type RootIR, type SlotDefaults } from '../../ir.ts';
import { truthy } from '../../shared/literal.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isCallLike, isFunctionBoundary, isFunctionLiteral, skipOuter, textOf } from '../syntax-helpers.ts';
import { isArrayCallback } from '../hoisting/page-parameters.ts';
import { slotOf } from '../fragment-arguments.ts';
import { argumentName, defaultsOf, slotLabel } from './defaults.ts';
import { guardPart, heldAtStart, noteFragmentGuard, noteGuardVariable } from '../hoisting/root-guards.ts';
import { ambientOf } from '../ambient-values.ts';
import { readsLive } from '../queries-as-signals.ts';
import { ambientArgument, ambientWritten, nameOfValue } from '../argument-sites.ts';
import { keyedFields } from '../module/drive.ts';
import { declarationOf } from '../checker-access.ts';
import { queryDataIn } from '../bindings/assignments.ts';
import { canHoist } from '../hoisting/hoisted-arguments.ts';
import { isConditionalStatement, mayLeave } from '../hoisting/pure-calls.ts';
import { testedReferences, totalText } from './passed-arguments.ts';
import { resolve } from '../resolution/traced-values.ts';

/** The methods of a list that give their callback each item's index second. */
const ITEM_INDEX_METHODS = new Set(['map', 'flatMap', 'forEach', 'filter', 'some', 'every', 'find', 'findIndex']);

/**
 * Like `conditionOf` for a fragment: the innermost guard on the path from the access
 * up to the fragment function that is one of the function's own parameter slots.
 * Guards on anything else (query data, local state) are dropped, which widens.
 */
export function fragmentCondition(mod: ModuleAnalysis, access: Ast.Node, fragment: FragmentIR): Condition {
  // What a hook's caller, a context's reader or a definition's reader reads: a fragment of
  // no function, where only a condition every query can compute for itself is a guard.
  const fn = mod.fragmentFns.get(fragment);
  if (!fn && !mod.consumers.has(fragment)) return null;
  const k = mod.kind;
  let child = access;
  for (let node = access.parent; node && !(fn && same(node, fn)); child = node, node = node.parent) {
    if (isFunctionBoundary(mod, node) && !isArrayCallback(mod, node)) return null;
    let guard: string | undefined;
    if (node.kind === k.IfStatement) {
      const statement = node as Ast.IfStatement;
      if (same(child, statement.thenStatement)) guard = guardOf(mod, fragment, fn, statement.expression, true);
      else if (same(child, statement.elseStatement)) guard = guardOf(mod, fragment, fn, statement.expression, false);
    } else if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      if (same(child, conditional.whenTrue)) guard = guardOf(mod, fragment, fn, conditional.condition, true);
      else if (same(child, conditional.whenFalse)) guard = guardOf(mod, fragment, fn, conditional.condition, false);
    } else if (node.kind === k.BinaryExpression) {
      const binary = node as Ast.BinaryExpression;
      if (same(child, binary.right)) {
        if (binary.operatorToken.kind === k.AmpersandAmpersandToken) guard = guardOf(mod, fragment, fn, binary.left, true);
        else if (binary.operatorToken.kind === k.BarBarToken) guard = guardOf(mod, fragment, fn, binary.left, false);
      }
    } else if (node.kind === k.Block) {
      // An exit before it: `if (!detailed) return null;` holds the rest of the block behind `detailed`.
      for (const statement of (node as Ast.Block).statements) {
        if (same(statement, child)) break;
        const exit = exitTest(mod, statement);
        if (exit) guard = guardOf(mod, fragment, fn, exit, false) ?? guard;
      }
    }
    if (guard) return new Set([guard]);
  }
  return null;
}

/** `if (test) return ...;` or `throw`, with no `else`: the test of an exit, after which the rest of the block runs only when it is false. */
function exitTest(mod: ModuleAnalysis, statement: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  if (statement.kind !== k.IfStatement || (statement as Ast.IfStatement).elseStatement) return undefined;
  let then: Ast.Node = (statement as Ast.IfStatement).thenStatement;
  if (then.kind === k.Block && (then as Ast.Block).statements.length === 1) then = (then as Ast.Block).statements[0]!;
  return then.kind === k.ReturnStatement || then.kind === k.ThrowStatement ? (statement as Ast.IfStatement).expression : undefined;
}

/** Registers the guard argument an expression stands for, if it is one. */
function guardOf(mod: ModuleAnalysis, fragment: FragmentIR, fn: FnNode | undefined, expression: Ast.Node, positive: boolean): string | undefined {
  const k = mod.kind;
  let node = skipOuter(mod, expression);
  while (node.kind === k.PrefixUnaryExpression && (node as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
    positive = !positive;
    node = skipOuter(mod, (node as Ast.PrefixUnaryExpression).operand);
  }
  if (node.kind === k.BinaryExpression) {
    // `a && b` being true means both are; `a || b` being false means both are.
    const binary = node as Ast.BinaryExpression;
    const operator = binary.operatorToken.kind;
    if ((positive && operator === k.AmpersandAmpersandToken) || (!positive && operator === k.BarBarToken)) {
      return guardOf(mod, fragment, fn, binary.right, positive) ?? guardOf(mod, fragment, fn, binary.left, positive);
    }
    return undefined;
  }
  const param = fn && slotOf(mod, node, fn);
  if (!param) return ambientGuard(mod, fragment, node, positive);
  const defaults = defaultsOf(mod, node, param);
  if (defaults.at(-1)!.kind === 'dynamic') return undefined;
  const use: ArgUse = positive ? 'guard' : 'not';
  const slot: ArgSlot = { index: param.index, path: param.path };
  const key = `${use}:${slotKey(slot)}`;
  noteFragmentGuard(mod, fragment, key, expression);
  let guards = mod.guards.get(fragment);
  if (!guards) mod.guards.set(fragment, (guards = new Map()));
  const existing = guards.get(key);
  if (!existing) guards.set(key, { slot, use, label: slotLabel(mod, param), defaults });
  else if (existing.defaults && defaultsKey(existing.defaults) !== defaultsKey(defaults)) existing.defaults = undefined;
  return key;
}

/**
 * A guard on an ambient value (`currency.value === 'EUR' && ...`): an `@include` every
 * operation computes for itself. Undefined (which widens) for anything else, and for a
 * context read of a definition's data, which cannot read one.
 */
function ambientGuard(mod: ModuleAnalysis, fragment: FragmentIR, node: Ast.Node, positive: boolean): string | undefined {
  const read = ambientOf(mod, node);
  if (!read || 'fail' in read) return undefined;
  // A live query's own signals (`current.loading.value`) are not values its operation can
  // be started with: they change with its answer. A read behind them is selected regardless.
  if (readsLive(mod, node, 0)) return undefined;
  if (read.contexts.length && mod.definitionConsumers.has(fragment)) return undefined;
  const key = `ambient:${positive}:${ambientKey({ ...read, type: 'Boolean!' })}`;
  noteFragmentGuard(mod, fragment, key, node);
  let guards = mod.guards.get(fragment);
  if (!guards) mod.guards.set(fragment, (guards = new Map()));
  if (!guards.has(key)) {
    guards.set(key, { slot: { index: -1, path: [] }, use: positive ? 'guard' : 'not', label: '', defaults: [], ambient: { read, node, positive } });
  }
  return key;
}

function guardArgumentOf(mod: ModuleAnalysis, fragment: FragmentIR, guard: Guard, defaults: SlotDefaults): string {
  const key = slotKey(guard.slot);
  const existing = fragment.arguments.find((arg) => arg.use === guard.use && slotKey(arg.slot) === key);
  if (existing) return existing.name;
  const hasValue = fragment.arguments.some((arg) => arg.use === 'value' && slotKey(arg.slot) === key);
  const base = guard.use === 'not' ? `not_${guard.label}` : hasValue ? `has_${guard.label}` : guard.label;
  const name = argumentName(mod, fragment, base);
  const leaf = defaults.at(-1)!;
  const value = leaf.kind === 'literal' && truthy(leaf.value);
  const fallback = constant(String(guard.use === 'guard' ? value : !value));
  fragment.arguments.push({ name, slot: guard.slot, use: guard.use, type: 'Boolean!', default: fallback, defaults });
  return name;
}

/** Turns guards into `@include` arguments once all reads of a fragment are known. */
export function finalizeFragment(mod: ModuleAnalysis, fragment: FragmentIR): void {
  const guards = mod.guards.get(fragment);
  const argument = (cond: Condition): string | undefined => {
    const name = guardArgument(cond);
    if (name !== undefined) noteGuardVariable(mod, fragment, name, mod.fragmentGuardSites.get(fragment)?.get([...cond!][0]!) ?? []);
    return name;
  };
  const guardArgument = (cond: Condition): string | undefined => {
    // A field carries one guard argument; reads behind different guards widen.
    if (!cond || cond.size !== 1 || !guards) return undefined;
    const guard = guards.get([...cond][0]!);
    if (guard?.ambient) {
      const { read, node, positive } = guard.ambient;
      if (ambientWritten(mod, node, fragment)) return undefined;
      const template = joinParts([positive ? '!!(' : '!(', ...read.template, ')']);
      const text = `${positive ? '!!' : '!'}(${textOf(mod, node)})`;
      return ambientArgument(mod, fragment, { ...read, template }, node, 'Boolean!', (positive ? '' : 'not_') + (nameOfValue(mod, node) ?? 'shown'), text, true);
    }
    if (!guard || !guard.defaults) return undefined;
    return guardArgumentOf(mod, fragment, guard, guard.defaults);
  };
  const keyed = keyedFields(mod, fragment.set, []);
  walkSelectionSets(fragment.set, (set) => {
    for (const field of set.fields.values()) field.include = keyed.get(set)?.has(field.key) ? undefined : argument(field.cond);
    for (const spread of set.spreads.values()) spread.include = argument(spread.cond);
  });
}

/**
 * Whether code at `site` runs while the root's function runs: not in a nested
 * function (other than an array callback) that may run later, when a guard evaluated
 * as the query starts can have a different outcome.
 */
export function isTimely(mod: ModuleAnalysis, site: Ast.Node, root: RootIR): boolean {
  const boundary = root.kind === 'operation' ? mod.operationMeta.get(root)?.boundary : mod.fragmentFns.get(root);
  if (boundary && !within(site, boundary)) return false;
  // The functions of `startPages()` run once per page, with what the page was requested with.
  const pages = root.kind === 'operation' ? mod.operationMeta.get(root)?.pages : undefined;
  for (let node = site.parent; node && !same(node, boundary) && !same(node, pages?.page) && !same(node, pages?.next); node = node.parent) {
    if (isFunctionBoundary(mod, node) && !isArrayCallback(mod, node)) return false;
  }
  return true;
}

/**
 * `<Avatar size={32} {...rest} />` → `<Avatar {...rest} size={32} />`: a prop (or an
 * object's property) moved after the spread that may override it, so it is the one passed.
 */
export function moveAfterFix(mod: ModuleAnalysis, name: string, at: Ast.Node, spread: Ast.Node, list: readonly Ast.Node[]): PassedFix | undefined {
  const k = mod.kind;
  const next = list[list.findIndex((each) => same(each, at)) + 1];
  if (!next) return undefined;
  const jsx = at.kind === k.JsxAttribute;
  return {
    description: `Pass "${name}" after the spread`,
    edits: [
      { file: mod.file, start: at.getStart(mod.sourceFile), end: next.getStart(mod.sourceFile), text: '' },
      { file: mod.file, start: spread.end, end: spread.end, text: `${jsx ? ' ' : ', '}${textOf(mod, at)}` },
    ],
  };
}

/**
 * What a value passed for a fragment argument is computed from that no query knows where it starts: an index a list's
 * method gives each item (`i` of `todos.map((t, i) => ...)`), or data of the query (`todo.text.length`).
 */
export function lateFrom(mod: ModuleAnalysis, node: Ast.Node): { kind: 'data' | 'index'; text: string; method?: string } | undefined {
  const k = mod.kind;
  let index: { kind: 'index'; text: string; method?: string } | undefined;
  const visit = (each: Ast.Node): void => {
    if (index || isFunctionLiteral(mod, each)) return;
    if (each.kind === k.Identifier) {
      const declaration = declarationOf(mod, each);
      const fn = declaration?.kind === k.Parameter ? declaration.parent : undefined;
      const call = fn && isFunctionLiteral(mod, fn) ? fn.parent : undefined;
      const member = call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments[0] === fn ? calleeMember(mod, (call as Ast.CallExpression).expression) : undefined;
      if (member?.name && ITEM_INDEX_METHODS.has(member.name) && (fn as Ast.ArrowFunction).parameters.indexOf(declaration as Ast.ParameterDeclaration) === 1) {
        index = { kind: 'index', text: (each as Ast.Identifier).text, method: member.name };
      }
      return;
    }
    each.forEachChild(visit);
  };
  visit(node);
  if (index) return index;
  const data = queryDataIn(mod, node);
  if (!data) return undefined;
  // (The read as written here, or the name of this module that holds the data: `todo` of `const todo = startQuery().todo(...)`.)
  if (data.pos >= node.pos && data.end <= node.end) return { kind: 'data', text: textOf(mod, data) };
  let holder: Ast.Node | undefined;
  const name = (each: Ast.Node): void => {
    if (holder || isFunctionLiteral(mod, each)) return;
    if (each.kind === k.Identifier && queryDataIn(mod, each)) holder = each;
    else each.forEachChild(name);
  };
  name(node);
  return { kind: 'data', text: textOf(mod, holder ?? data) };
}

export function unknownPassed(mod: ModuleAnalysis, reason: 'cloned' | 'late' | 'local' | 'spread' | 'computed' | 'written' | 'throws' | 'definition', node: Ast.Node): Extract<PassedValue, { kind: 'unknown' }> {
  return { kind: 'unknown', reason, text: textOf(mod, node), start: node.getStart(mod.sourceFile), end: node.end };
}

/**
 * The guards on the way from a call up to the function that starts the query, for
 * values the call passes that are hoisted to where the query starts: the ones that
 * can be hoisted as well, as one condition, and whether any other might be about
 * the value (a guard on query data cannot be: the value is read before the data).
 */
export function hoistContext(mod: ModuleAnalysis, site: Ast.Node, operation: OperationIR): { when: string | undefined; unsure: boolean; unmodeled: boolean; before?: Ast.Node[] } {
  const meta = mod.operationMeta.get(operation)!;
  const k = mod.kind;
  // One group per guard, innermost first; within a guard, the source's operand order,
  // since an earlier operand can be what makes a later one safe (`p.opts && p.opts.size > 0`).
  const groups: { node: Ast.Node; positive: boolean; nullish?: true }[][] = [];
  let unsure = false;
  let unmodeled = false;
  const before: Ast.Node[] = [];
  const atom = (expression: Ast.Node, positive: boolean, parts: { node: Ast.Node; positive: boolean; nullish?: true }[]): void => {
    let node = skipOuter(mod, expression);
    while (node.kind === k.PrefixUnaryExpression && (node as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
      positive = !positive;
      node = skipOuter(mod, (node as Ast.PrefixUnaryExpression).operand);
    }
    if (node.kind === k.BinaryExpression) {
      // `a && b` being true means both are; `a || b` being false means both are.
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if ((positive && operator === k.AmpersandAmpersandToken) || (!positive && operator === k.BarBarToken)) {
        atom(binary.left, positive, parts);
        atom(binary.right, positive, parts);
        return;
      }
    }
    if (canHoist(mod, node, operation, 'guard')) parts.push({ node, positive });
    else if (!isQueryData(mod, node)) unsure = true;
  };
  const guard = (expression: Ast.Node, positive: boolean) => {
    const parts: { node: Ast.Node; positive: boolean }[] = [];
    atom(expression, positive, parts);
    groups.push(parts);
  };
  let child = site;
  let node = site.parent;
  // A guard whose branch holds the call that starts the query held when it started (see `guardsOnPath`).
  const held = heldAtStart(mod, meta);
  for (; node && !same(node, meta.boundary) && !same(node, meta.pages?.page) && !same(node, meta.pages?.next); child = node, node = node.parent) {
    if (isFunctionBoundary(mod, node) && !isArrayCallback(mod, node)) return { when: undefined, unsure: true, unmodeled: true };
    if (held(child)) continue;
    if (node.kind === k.IfStatement) {
      const statement = node as Ast.IfStatement;
      if (same(child, statement.thenStatement)) guard(statement.expression, true);
      else if (same(child, statement.elseStatement)) guard(statement.expression, false);
    } else if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      if (same(child, conditional.whenTrue)) guard(conditional.condition, true);
      else if (same(child, conditional.whenFalse)) guard(conditional.condition, false);
    } else if (node.kind === k.BinaryExpression) {
      const binary = node as Ast.BinaryExpression;
      if (same(child, binary.right)) {
        if (binary.operatorToken.kind === k.AmpersandAmpersandToken) guard(binary.left, true);
        else if (binary.operatorToken.kind === k.BarBarToken) guard(binary.left, false);
        else if (binary.operatorToken.kind === k.QuestionQuestionToken) {
          const left = skipOuter(mod, binary.left);
          if (canHoist(mod, left, operation, 'guard')) groups.push([{ node: left, positive: true, nullish: true }]);
          else unsure = true;
        }
      }
    } else if (node.kind === k.Block || node.kind === k.SourceFile) {
      // A way out after the query starts is not part of `when`.
      for (const statement of (node as Ast.Block).statements) {
        if (same(statement, child)) break;
        if (statement.end > meta.callStart && mayLeave(mod, statement)) unmodeled = true;
        if (statement.end > meta.callStart) before.push(statement);
      }
    } else if (isConditionalStatement(mod, node, child)) {
      unmodeled = true;
    }
  }
  if (meta.boundary && !node) unsure = true;
  // Outermost first; what an earlier operand proves present is not made optional later.
  const known = new Set<string>();
  const parts: string[] = [];
  for (const { node: guarded, positive, nullish } of groups.reverse().flat()) {
    const text = totalText(mod, guarded, known);
    if (text === undefined) {
      unsure = true;
      continue;
    }
    parts.push(guardPart(mod, guarded, text, positive, nullish));
    if (positive && !nullish) for (const ref of testedReferences(mod, guarded)) known.add(ref);
  }
  return { when: parts.length ? parts.join(' && ') : undefined, unsure, unmodeled, before };
}

/**
 * Source text of a guard evaluated where the query starts, made unable to throw:
 * there it runs before the narrowing the source relies on (an early exit, a `switch`,
 * a type guard), so `p.on` becomes `p?.on`. Wherever the source evaluates the guard
 * without throwing both agree; where the source would not get that far, the read it
 * guards does not happen either. Undefined when it can throw some other way.
 */
export function guardText(mod: ModuleAnalysis, expression: Ast.Node): string | undefined {
  return totalText(mod, expression);
}

/** Whether every name a guard reads holds schema data, which no hoisted value reads. */
function isQueryData(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const k = mod.kind;
  let names = 0;
  let other = false;
  const visit = (node: Ast.Node) => {
    if (other) return;
    if (node.kind === k.Identifier) {
      const parent = node.parent;
      if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
      names++;
      if (!resolve(mod, node).targets.length) other = true;
      return;
    }
    if (isCallLike(mod, node) || isFunctionBoundary(mod, node)) other = true;
    else node.forEachChild(visit);
  };
  visit(expression);
  return names > 0 && !other;
}

