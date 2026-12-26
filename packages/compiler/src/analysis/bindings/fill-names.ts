/**
 * Which names of a module something may be put into, by the syntax alone and read once per module: the filter `fillsOf`
 * asks before the checker. It reads the tree, not the text, so that a cast, a `!`, a `?.(` or a comment changes nothing.
 */
import type { Ast } from '../../checker/backend.ts';
import { FILLERS } from '../builtins.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { calleeMember, skipOuter } from '../syntax-helpers.ts';
import { placesWritten } from '../written-places.ts';
import { isAssignment } from './assignments.ts';

export interface FillNames {
  /** Names in what a filler is called on or what is assigned to by a key (`rows.push(...)`, `(open ? a : b).push(...)`, `acc.open[0] = ...`). */
  readonly filled: Set<string>;
  /** What a filler is called on, by its last name: `open`, `.open` of `acc.open.push(...)`, `.` for one without (`m.get(key)!.push(...)`). */
  readonly fillers: Set<string>;
  /** The names a binding's value is given besides its own (`let out = rows ?? []`, `into = rows`). */
  readonly again: Map<string, Set<string>>;
  /** Names whose items are taken out (`m.values()`, `for (... of m)`, `[...m]`) or that are handed to a function. */
  readonly takenOut: Set<string>;
  /** Names a collection is made of (`new Map(groups)`). */
  readonly copied: Set<string>;
  /** A member that is named again (`const out = acc.open`), as `acc` and `open` with a `\0` between them; by a key, `acc` and nothing. */
  readonly members: Set<string>;
  /** Names kept in an object or a list (`{ open }`, `[rows]`). */
  readonly kept: Set<string>;
}

const TAKES_OUT = new Set(['values', 'entries', 'forEach', 'map', 'flatMap', 'filter', 'find', 'findLast', 'some', 'every', 'reduce', 'reduceRight', 'at', 'pop', 'shift']);
const COPIES = new Set(['Map', 'Set', 'WeakMap', 'WeakSet', 'Array']);

export function fillNames(mod: ModuleAnalysis): FillNames {
  if (mod.fillNames) return mod.fillNames;
  const k = mod.kind;
  const names: FillNames = mod.fillNames = {
    filled: new Set(), fillers: new Set(), again: new Map(), takenOut: new Set(), copied: new Set(), members: new Set(), kept: new Set(),
  };
  const all = (node: Ast.Node, into: Set<string>): void => {
    if (node.kind === k.Identifier) into.add((node as Ast.Identifier).text);
    node.forEachChild((child) => all(child, into));
  };
  const add = (value: Ast.Node, into: Set<string>) => {
    for (const each of valuesOf(mod, value.kind === k.SpreadElement ? (value as Ast.SpreadElement).expression : value)) if (each.kind === k.Identifier) into.add((each as Ast.Identifier).text);
  };
  /** `target = value`, `const target = value`: one more name for each binding the value may be. */
  const alias = (target: Ast.Node, value: Ast.Node) => {
    for (const each of valuesOf(mod, value)) {
      if (each.kind === k.Identifier && target.kind === k.Identifier) {
        const { text } = each as Ast.Identifier;
        names.again.set(text, (names.again.get(text) ?? new Set()).add((target as Ast.Identifier).text));
      }
      const member = calleeMember(mod, each);
      // (`const into = (by[key] ??= [])`: under a key that names none, any of them.)
      if (member && member.receiver.kind === k.Identifier) names.members.add(`${(member.receiver as Ast.Identifier).text}\0${member.name ?? ''}`);
    }
  };
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.CallExpression || node.kind === k.NewExpression) {
      const { expression, arguments: args = [] } = node as Ast.CallExpression;
      const member = node.kind === k.CallExpression ? calleeMember(mod, expression) : undefined;
      if (member && FILLERS.has(member.name ?? '')) {
        all(member.receiver, names.filled);
        names.fillers.add(member.receiver.kind === k.Identifier ? (member.receiver as Ast.Identifier).text : `.${calleeMember(mod, member.receiver)?.name ?? ''}`);
      }
      if (member && TAKES_OUT.has(member.name ?? '')) add(member.receiver, names.takenOut);
      for (const arg of args) add(arg, names.takenOut);
      const callee = skipOuter(mod, expression);
      if (node.kind === k.NewExpression && args[0] && callee.kind === k.Identifier && COPIES.has((callee as Ast.Identifier).text)) add(args[0], names.copied);
    } else if (node.kind === k.SpreadElement) add((node as Ast.SpreadElement).expression, names.takenOut);
    else if (node.kind === k.ForOfStatement) add((node as Ast.ForOfStatement).expression, names.takenOut);
    else if (node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).initializer) alias((node as Ast.VariableDeclaration).name, (node as Ast.VariableDeclaration).initializer!);
    else if (isAssignment(mod, node)) alias(skipOuter(mod, node.left), node.right);
    else if (node.kind === k.ArrayLiteralExpression) for (const element of (node as Ast.ArrayLiteralExpression).elements) add(element, names.kept);
    else if (node.kind === k.ShorthandPropertyAssignment) add((node as Ast.ShorthandPropertyAssignment).name, names.kept);
    else if (node.kind === k.PropertyAssignment && nameOfProperty(mod, (node as Ast.PropertyAssignment).name) !== undefined) add((node as Ast.PropertyAssignment).initializer, names.kept);
    for (const place of placesWritten(mod, node)) if (place.kind !== k.Identifier) all(place, names.filled);
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
  return names;
}

/** The expressions a value may be, past wrappers, the branches of a `?:` and the operands of `??`, `||`, `&&`, a comma and an assignment. */
export function valuesOf(mod: ModuleAnalysis, value: Ast.Node, depth = 0): Ast.Node[] {
  const k = mod.kind;
  const inner = skipOuter(mod, value);
  if (depth > 16) return [inner];
  if (inner.kind === k.ConditionalExpression) {
    const { whenTrue, whenFalse } = inner as Ast.ConditionalExpression;
    return [...valuesOf(mod, whenTrue, depth + 1), ...valuesOf(mod, whenFalse, depth + 1)];
  }
  if (inner.kind !== k.BinaryExpression) return [inner];
  const { left, right, operatorToken: { kind: operator } } = inner as Ast.BinaryExpression;
  if (operator === k.BarBarToken || operator === k.QuestionQuestionToken || (isAssignment(mod, inner) && operator !== k.EqualsToken)) {
    return [...valuesOf(mod, left, depth + 1), ...valuesOf(mod, right, depth + 1)];
  }
  return operator === k.AmpersandAmpersandToken || operator === k.CommaToken || operator === k.EqualsToken ? valuesOf(mod, right, depth + 1) : [inner];
}
