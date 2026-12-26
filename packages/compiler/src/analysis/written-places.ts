/**
 * Which places code writes, by the syntax alone: the left of an assignment, each target of a pattern (`[a, b.c] = pair`,
 * `({ x: a = other } = pair)`), what `++`, `--`, `for (a of list)` and a second `var a` set. A visitor that looks for writes
 * asks here, so that it sees every form.
 */
import type { Ast } from '../checker/backend.ts';
import { same } from '../shared/node-keys.ts';
import { isAssignment, keepsWhatIsSet } from './bindings/assignments.ts';
import { isListValue } from './resolution/member-types.ts';
import type { ModuleAnalysis } from './module/module-analysis.ts';
import { nameOfProperty } from './module-syntax.ts';
import { isWrapper, skipOuter } from './syntax-helpers.ts';

/** The places a node writes itself (not the nodes in it), without what is wrapped around them: names and member accesses. */
export function placesWritten(mod: ModuleAnalysis, node: Ast.Node): readonly Ast.Node[] {
  const k = mod.kind;
  if (isAssignment(mod, node)) return node.operatorToken.kind === k.EqualsToken ? targetsOf(mod, node.left) : [skipOuter(mod, node.left)];
  if (node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression) {
    const { operator, operand } = node as Ast.PrefixUnaryExpression;
    return operator === k.PlusPlusToken || operator === k.MinusMinusToken ? [skipOuter(mod, operand)] : [];
  }
  if (node.kind === k.ForOfStatement || node.kind === k.ForInStatement) {
    const { initializer } = node as Ast.ForOfStatement;
    return initializer.kind === k.VariableDeclarationList ? [] : targetsOf(mod, initializer);
  }
  // `var a = b` where `a` is there already (a parameter, an earlier `var`): the same binding.
  if (node.kind === k.VariableDeclaration && isVar(mod, node) && ((node as Ast.VariableDeclaration).initializer || node.parent.parent?.kind !== k.VariableStatement)) {
    return targetsOf(mod, (node as Ast.VariableDeclaration).name);
  }
  return [];
}

/** Whether a declaration is a `var`'s. */
function isVar(mod: ModuleAnalysis, declaration: Ast.Node): boolean {
  const { NodeFlags } = mod.host.backend.ast;
  const list = declaration.parent;
  return list?.kind === mod.kind.VariableDeclarationList && !(list.flags & (NodeFlags.Let | NodeFlags.Const | NodeFlags.Using));
}

/** The places in the target of an assignment: itself, or each one in a pattern. */
function targetsOf(mod: ModuleAnalysis, target: Ast.Node): Ast.Node[] {
  const k = mod.kind;
  const inner = skipOuter(mod, target);
  switch (inner.kind) {
    case k.ArrayLiteralExpression:
      return (inner as Ast.ArrayLiteralExpression).elements.flatMap((element) => targetsOf(mod, element));
    case k.ObjectLiteralExpression:
      return (inner as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
        property.kind === k.ShorthandPropertyAssignment ? [(property as Ast.ShorthandPropertyAssignment).name as Ast.Node]
          : property.kind === k.PropertyAssignment ? targetsOf(mod, (property as Ast.PropertyAssignment).initializer)
          : property.kind === k.SpreadAssignment ? targetsOf(mod, (property as Ast.SpreadAssignment).expression) : []);
    case k.SpreadElement:
      return targetsOf(mod, (inner as Ast.SpreadElement).expression);
    // `[a = fallback] = list`.
    case k.BinaryExpression:
      return isAssignment(mod, inner) ? targetsOf(mod, inner.left) : [];
    case k.ArrayBindingPattern:
    case k.ObjectBindingPattern:
      return (inner as Ast.ArrayBindingPattern).elements.flatMap((element) => {
        const name = element.kind === k.BindingElement ? (element as Ast.BindingElement).name : undefined;
        return name ? targetsOf(mod, name) : [];
      });
    case k.OmittedExpression:
      return [];
    default:
      return [inner];
  }
}

/** Whether code in `scope` writes a binding of this name (a shadowing one counts too: only its name is asked). */
export function writesName(mod: ModuleAnalysis, scope: Ast.Node, name: string): boolean {
  const k = mod.kind;
  let found = false;
  const visit = (node: Ast.Node): void => {
    if (found) return;
    found = placesWritten(mod, node).some((place) => place.kind === k.Identifier && (place as Ast.Identifier).text === name);
    if (!found) node.forEachChild(visit);
  };
  visit(scope);
  return found;
}

/** The assignment, update, loop or `delete` that writes `node`: the target itself, or one inside a pattern (`[list[0]] = [x]`). */
export function writtenAt(mod: ModuleAnalysis, node: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  let target = node;
  for (let depth = 0; depth < 32; depth++) {
    while (target.parent && isWrapper(mod, target.parent)) target = target.parent;
    const parent = target.parent;
    if (!parent) return undefined;
    if (isAssignment(mod, parent)) return same(parent.left, target) ? parent : undefined;
    if (parent.kind === k.DeleteExpression) return parent;
    if (parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression) {
      const operator = (parent as Ast.PrefixUnaryExpression).operator;
      return operator === k.PlusPlusToken || operator === k.MinusMinusToken ? parent : undefined;
    }
    if ((parent.kind === k.ForOfStatement || parent.kind === k.ForInStatement) && same((parent as Ast.ForOfStatement).initializer, target)) return parent;
    // Inside a pattern written as a literal: `[a, list[0]] = ...`, `({ cell: item.cell } = ...)`.
    if (parent.kind === k.ArrayLiteralExpression || parent.kind === k.SpreadElement || parent.kind === k.SpreadAssignment || parent.kind === k.ObjectLiteralExpression ||
        (parent.kind === k.ShorthandPropertyAssignment && same((parent as Ast.ShorthandPropertyAssignment).name, target)) ||
        (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, target))) {
      target = parent;
      continue;
    }
    return undefined;
  }
  return undefined;
}

/** From a value to what a target of a pattern gets of it: a property's name, an item's index, or `null` for any item of a list. */
export type PatternStep = string | number | null;

/** One value a target of a pattern may get: what is at `steps` in `source` (nothing there: `source` itself, a default). */
export interface PatternSource {
  readonly source: Ast.Node;
  readonly steps: readonly PatternStep[];
  /** Part of it is a copy or a key the syntax does not name (`{ ...rest }`, `{ [key]: x }`). */
  readonly opaque: boolean;
}

/**
 * Every value the pattern around a target may give it, defaults first: of `x` in `({ a: { x = other } = fallback } = value)`,
 * `other`, `x` in `fallback` and `a.x` in `value`. Empty for a node that is no target inside a pattern or a `for...of`.
 */
export function patternSources(mod: ModuleAnalysis, target: Ast.Node): readonly PatternSource[] {
  const k = mod.kind;
  const out: PatternSource[] = [];
  const steps: PatternStep[] = [];
  let opaque = false;
  let written = false;
  const add = (source: Ast.Node, first?: null) => out.push({ source, steps: [...(first === null ? [null] : []), ...steps.toReversed()], opaque });
  let node = target;
  for (;;) {
    while (node.parent && isWrapper(mod, node.parent)) node = node.parent;
    const parent = node.parent;
    if (parent?.kind === k.ShorthandPropertyAssignment && same((parent as Ast.ShorthandPropertyAssignment).name, node)) {
      const fallback = (parent as Ast.ShorthandPropertyAssignment).objectAssignmentInitializer;
      if (fallback) add(fallback);
      steps.push((node as Ast.Identifier).text);
      node = parent.parent;
    } else if (parent?.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, node)) {
      const name = nameOfProperty(mod, (parent as Ast.PropertyAssignment).name);
      opaque ||= name === undefined;
      steps.push(name ?? '');
      node = parent.parent;
    } else if (parent?.kind === k.SpreadAssignment) {
      opaque = true; // `{ ...rest } = value`: a copy of the remaining properties
      node = parent.parent;
    } else if (parent?.kind === k.SpreadElement) {
      steps.push(null);
      node = parent.parent;
    } else if (parent?.kind === k.ArrayLiteralExpression) {
      steps.push((parent as Ast.ArrayLiteralExpression).elements.findIndex((element) => same(element, node)));
      node = parent;
    } else if (parent && isAssignment(mod, parent) && parent.operatorToken.kind === k.EqualsToken && same(parent.left, node)) {
      // The pattern's own assignment, or a default in one around it.
      add(parent.right);
      written = true;
      node = parent;
    } else {
      if (parent?.kind === k.ForOfStatement && same((parent as Ast.ForOfStatement).initializer, node)) {
        add((parent as Ast.ForOfStatement).expression, null);
        written = true;
      }
      return written ? out : [];
    }
  }
}

/** The values written out at `steps` of a value (`b` at `0` of `[b]`), each as `at` says; undefined where the syntax does not show them all. */
export function writtenOut(mod: ModuleAnalysis, { source, steps, opaque }: PatternSource): Ast.Node[] | undefined {
  const k = mod.kind;
  if (opaque) return undefined;
  let values: Ast.Node[] = [source];
  for (const step of steps) {
    const next: Ast.Node[] = [];
    for (const value of values) {
      const inner = skipOuter(mod, value);
      if (inner.kind === k.ArrayLiteralExpression && typeof step !== 'string') {
        const { elements } = inner as Ast.ArrayLiteralExpression;
        if (elements.some((element) => element.kind === k.SpreadElement)) return undefined;
        next.push(...(step === null ? elements : elements.slice(step, step + 1)));
      } else if (inner.kind === k.ObjectLiteralExpression && typeof step === 'string') {
        const { properties } = inner as Ast.ObjectLiteralExpression;
        if (properties.some((property) => property.kind === k.SpreadAssignment || nameOfProperty(mod, (property as Ast.PropertyAssignment).name) === undefined)) return undefined;
        const property = properties.findLast((each) => nameOfProperty(mod, (each as Ast.PropertyAssignment).name) === step);
        if (property?.kind === k.PropertyAssignment) next.push((property as Ast.PropertyAssignment).initializer);
        else if (property?.kind === k.ShorthandPropertyAssignment) next.push((property as Ast.ShorthandPropertyAssignment).name);
        else if (property) return undefined;
      } else return undefined;
    }
    values = next;
  }
  return values;
}

/**
 * What the assignment, pattern or loop that writes `place` puts there, as expressions (`[todo, other]` for
 * `[rows[0] = other] = [todo]`): the list itself where any of its items is (`[rows[0]] = more`). None where it puts in no
 * value of its own (`rows[0]++`, `delete rows[0]`); undefined where the compiler cannot tell.
 */
export function valuesPut(mod: ModuleAnalysis, place: Ast.Node): readonly Ast.Node[] | undefined {
  const at = writtenAt(mod, place);
  if (!at) return [];
  if (isAssignment(mod, at) && same(skipOuter(mod, at.left), place)) return keepsWhatIsSet(mod, at) ? [at.right] : [];
  const out: Ast.Node[] = [];
  for (const each of patternSources(mod, place)) {
    const items = each.steps.length === 1 && typeof each.steps[0] !== 'string' && !each.opaque && isListValue(mod, each.source) ? [each.source] : undefined;
    const values = writtenOut(mod, each) ?? items;
    if (!values) return undefined;
    out.push(...values);
  }
  return out;
}
