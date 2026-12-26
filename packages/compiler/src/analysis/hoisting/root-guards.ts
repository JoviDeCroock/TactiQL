/**
 * Conditions that can be computed at the start (`flag && q.todos()`) and become `@include` variables.
 */
import type { HoistedGuard, OperationMeta } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import type { Ast } from '../../checker/backend.ts';
import { DEFINE_QUERY } from '../../schema/codegen.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import type { Condition, FragmentIR, OperationIR, RootIR } from '../../ir.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { nameOfValue } from '../argument-sites.ts';
import { isFunctionBoundary, reportAt, skipOuter, sourceText, textOf } from '../syntax-helpers.ts';
import { fragmentCondition } from '../places/fragment-guards.ts';
import { testedReferences, totalText } from '../places/passed-arguments.ts';
import { startName } from '../bindings/assignments.ts';
import { declarationOf } from '../checker-access.ts';
import { nodeAt } from '../owners/owner-guards.ts';
import { canHoist } from './hoisted-arguments.ts';
import { existenceTest, partsOf } from './quiet-code.ts';
import { isArrayCallback } from './page-parameters.ts';
import { exitsOf, isConditionalStatement, mayLeave } from './pure-calls.ts';

/** One guard as tested where the query starts, remembering the name its variable gets. */
export function guardPart(mod: ModuleAnalysis, expression: Ast.Node, text: string, positive: boolean, nullish: boolean | undefined): string {
  const part = nullish ? `(${text}) == null` : `${positive ? '!!' : '!'}(${text})`;
  const name = nullish ? undefined : nameOfValue(mod, expression);
  if (name !== undefined && !mod.guardNames.has(part)) mod.guardNames.set(part, `${positive ? '' : 'not_'}${name}`);
  const start = expression.getStart(mod.sourceFile);
  let sites = mod.guardSites.get(part);
  if (!sites) mod.guardSites.set(part, (sites = []));
  if (!sites.some((site) => site.start === start)) sites.push({ start, end: expression.end });
  return part;
}

/**
 * Where the guards an `@include` variable of one of this module's operations, or a guard
 * argument of one of its fragments, tests are written, for `tactiql why`. None for a
 * variable that is not a guard of the operation itself (one a fragment's guard becomes, linked).
 */
export function guardSourcesOf(mod: ModuleAnalysis, root: string, variable: string): readonly { start: number; end: number; text: string }[] {
  const ir = mod.operations.find((candidate) => candidate.name === root) ?? mod.fragments.get(root);
  const sites = ir && mod.guardVariables.get(ir)?.get(variable);
  return (sites ?? []).map((site) => ({ ...site, text: sourceText(mod).slice(site.start, site.end) }));
}

/** Remembers where a guard of a fragment is written (see `guardSourcesOf`). */
export function noteFragmentGuard(mod: ModuleAnalysis, fragment: FragmentIR, key: string, node: Ast.Node): void {
  let byKey = mod.fragmentGuardSites.get(fragment);
  if (!byKey) mod.fragmentGuardSites.set(fragment, (byKey = new Map()));
  let sites = byKey.get(key);
  if (!sites) byKey.set(key, (sites = []));
  const start = node.getStart(mod.sourceFile);
  if (!sites.some((site) => site.start === start)) sites.push({ start, end: node.end });
}

/** Records the guards a variable (an operation's) or argument (a fragment's) tests (see `guardSourcesOf`). */
export function noteGuardVariable(mod: ModuleAnalysis, root: RootIR, name: string, sites: readonly { start: number; end: number }[]): void {
  let byName = mod.guardVariables.get(root);
  if (!byName) mod.guardVariables.set(root, (byName = new Map()));
  const known = byName.get(name) ?? [];
  for (const site of sites) if (!known.some((other) => other.start === site.start)) known.push(site);
  byName.set(name, known.sort((a, b) => a.start - b.start));
}

/**
 * The condition under which an access runs, as far as it can be decided where the
 * query starts. Guards that depend on later values are dropped, which only ever
 * widens the condition, so the data is there whenever the access happens.
 */
export function conditionOf(mod: ModuleAnalysis, access: Ast.Node, root: RootIR): Condition {
  if (root.kind !== 'operation') return fragmentCondition(mod, access, root);
  // Mutations and subscriptions start when they are called; there is no earlier
  // moment at which a guard could be decided.
  if (root.operation !== 'query') return null;
  const guards = guardsOnPath(mod, access, root, false);
  // A guard that could throw where the query starts is dropped, which widens.
  const known = new Set<string>();
  const parts: string[] = [];
  const add = (expression: Ast.Node, positive: boolean, nullish: boolean | undefined): void => {
    // `a && b` holding is `a` and `b` holding (and `a || b` failing, both failing): one
    // guard each, so `if (a) if (b)` and `a && b &&` give the same condition.
    const inner = skipOuter(mod, expression);
    const operator = inner.kind === mod.kind.BinaryExpression ? (inner as Ast.BinaryExpression).operatorToken.kind : undefined;
    if (!nullish && operator === (positive ? mod.kind.AmpersandAmpersandToken : mod.kind.BarBarToken)) {
      add((inner as Ast.BinaryExpression).left, positive, nullish);
      add((inner as Ast.BinaryExpression).right, positive, nullish);
      return;
    }
    const text = totalText(mod, expression, known);
    if (text === undefined) return;
    parts.push(guardPart(mod, expression, text, positive, nullish));
    if (positive && !nullish) for (const ref of testedReferences(mod, expression)) known.add(ref);
  };
  for (const { expression, positive, nullish } of guards?.hoisted ?? []) add(expression, positive, nullish);
  if (!parts.length) return null;
  const condition = parts.join(' && ');
  mod.conjuncts.set(condition, parts);
  return new Set([condition]);
}

/**
 * A root field read under a guard that cannot be evaluated where the query starts is
 * fetched regardless (see `conditionOf`): the query is sent even when the guard is
 * false. Said as a warning when the guard could be computed before the query starts
 * (it uses nothing that exists only after: a call, say), with how.
 */
export function checkRootGuard(mod: ModuleAnalysis, access: Ast.Node, operation: OperationIR, field: string): void {
  if (operation.operation !== 'query' || field === '__typename') return;
  const blocked = guardsOnPath(mod, access, operation, false)?.blocked;
  if (!blocked) return;
  const meta = mod.operationMeta.get(operation)!;
  // A guard on query data, or on values computed after the query starts, cannot move before it;
  // one that is written after the start must not (its value at the read is what counts). What
  // can move is a call of values that exist when the query starts.
  if (!movableCall(mod, blocked, meta)) return;
  const guard = textOf(mod, blocked);
  const fix = meta.pages?.kind === 'definition'
    ? `Make it part of the definition's argument, (query, { ok }) => (ok ? ... : ...), and compute it where "${meta.pages.name ?? DEFINE_QUERY}" is run ` +
      `(startQuery(${meta.pages.name ?? DEFINE_QUERY}, { ok: ${guard} })), so the query sends nothing when no root field is read.`
    : `Assign it to a const before ${startName(mod, meta.pages)} (const ok = ${guard};) and test that, so the query sends nothing when no root field is read.`;
  reportAt(mod, 'warning', codes.rootGuardNotDecided, blocked,
    `"${guard}" cannot be decided when the query starts, so "${field}" is fetched regardless: ${operation.name} is sent even when ` +
    `it is false. ${fix}`);
}

/** Whether a guard is a call of values that exist when the query starts: one that could move before it (see `checkRootGuard`). */
function movableCall(mod: ModuleAnalysis, guard: Ast.Node, meta: OperationMeta): boolean {
  let movable = true;
  let call = false;
  const visit = (node: Ast.Node) => {
    if (!movable) return;
    if (node.kind === mod.kind.CallExpression || node.kind === mod.kind.NewExpression) call = true;
    if (node.kind === mod.kind.Identifier) {
      const declaration = declarationOf(mod, node);
      if (declaration && declaration.getSourceFile().fileName === mod.file && meta.boundary && within(declaration, meta.boundary) &&
        declaration.end > meta.callStart) movable = false;
    }
    if (!isFunctionBoundary(mod, node)) node.forEachChild(visit);
  };
  visit(guard);
  return movable && call;
}

/**
 * TACTIQL1101's advice for a guard at a range of an operation's function: undefined unless it
 * is a call that could move before the query starts; else how to write it (see `checkRootGuard`).
 */
export function movableGuardFix(mod: ModuleAnalysis, operation: OperationIR, start: number, end: number): string | undefined {
  const meta = mod.operationMeta.get(operation);
  const node = nodeAt(mod, start, end);
  if (!meta || !node || !movableCall(mod, node, meta)) return undefined;
  const guard = textOf(mod, node);
  return meta.pages?.kind === 'definition'
    ? `Make it part of the definition's argument, (query, { ok }) => (ok ? ... : ...), and compute it where "${meta.pages.name ?? DEFINE_QUERY}" is run ` +
      `(startQuery(${meta.pages.name ?? DEFINE_QUERY}, { ok: ${guard} })), so it is @include.`
    : `Assign it to a const before ${startName(mod, meta.pages)} (const ok = ${guard};) and test that, so it is @include: fetched only while it holds.`;
}

/**
 * Whether a node holds the call that starts the query (`meta.callStart`): a branch that does
 * was taken when the query started, so what guards it is no condition of the query.
 */
export function heldAtStart(mod: ModuleAnalysis, meta: OperationMeta): (node: Ast.Node) => boolean {
  return (node) => node.getStart(mod.sourceFile) <= meta.callStart && meta.callStart < node.end;
}

/**
 * The guards on the way from an access up to the function that starts the query,
 * outermost first: branches of `if`, `?:`, `&&`, `||` and `??`, and early exits
 * before it (`if (!user) return null;`). `hoisted` are those that can be evaluated
 * where the query starts; `blocked` is the first that cannot, and `blockedWhen` says when the access runs (it "holds").
 * `unmodeled` is the outermost statement that decides whether the access runs in a way that is not a
 * guard: a loop, `try`, a `switch` case, an exit after the query starts that is not
 * an `if` of its own. A guard is only as good as the moment it runs, and code in a
 * nested function may run long after the query started, so unless
 * `throughFunctions` is set only array callbacks are seen through; undefined when
 * the walk cannot reach that function.
 */
export function guardsOnPath(mod: ModuleAnalysis, 
  access: Ast.Node,
  operation: OperationIR,
  throughFunctions: boolean,
): { hoisted: HoistedGuard[]; blocked: Ast.Node | undefined; blockedWhen: string; unmodeled: Ast.Node | undefined; before: Ast.Node[] } | undefined {
  const meta = mod.operationMeta.get(operation)!;
  const k = mod.kind;
  const hoisted: HoistedGuard[] = [];
  let blocked: Ast.Node | undefined;
  let blockedWhen = 'holds';
  const block = (expression: Ast.Node, positive: boolean, nullish?: true) => {
    blocked = expression;
    blockedWhen = nullish ? 'is null or undefined' : positive ? 'holds' : 'does not hold';
  };
  let unmodeled: Ast.Node | undefined;
  const before: Ast.Node[] = [];
  const guard = (expression: Ast.Node, positive: boolean, nullish?: true) => {
    // `if (!user) return` guards on `user`.
    expression = skipOuter(mod, expression);
    while (!nullish && expression.kind === k.PrefixUnaryExpression && (expression as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
      positive = !positive;
      expression = skipOuter(mod, (expression as Ast.PrefixUnaryExpression).operand);
    }
    // `open && todo.done && <Details />` holding is each part holding: the parts the query can compute
    // are kept (`@include(if: $open)`), the others dropped, which only widens. Not when what it cannot
    // compute only tests that an object is there (`props && todo && ...`): that guard is kept whole, as before.
    if (!nullish && !canHoist(mod, expression, operation, 'guard')) {
      const parts = partsOf(mod, expression, positive);
      const lost = parts.filter((part) => !canHoist(mod, skipOuter(mod, part), operation, 'guard'));
      if (parts.length > 1 && lost.some((part) => !existenceTest(mod, part))) {
        for (const part of parts.reverse()) {
          if (canHoist(mod, skipOuter(mod, part), operation, 'guard')) guard(part, positive);
          else block(expression, positive); // (said as written: "ready && p.opts")
        }
        return;
      }
    }
    if (canHoist(mod, expression, operation, 'guard')) hoisted.push(nullish ? { expression, positive, nullish } : { expression, positive });
    else block(expression, positive, nullish); // the outermost one, since the walk goes outwards
  };

  let child = access;
  let node = access.parent;
  // A guard whose branch holds the call that starts the query held when it started: the query is no
  // more conditional on it than on anything else before it. Written into the call as a variable, its
  // expression would run a second time (a getter may answer otherwise: QA13 #16).
  const held = heldAtStart(mod, meta);
  for (; node && !same(node, meta.boundary) && !same(node, meta.pages?.page) && !same(node, meta.pages?.next); child = node, node = node.parent) {
    if (isFunctionBoundary(mod, node) && !isArrayCallback(mod, node) && !throughFunctions) return undefined;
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
        else if (binary.operatorToken.kind === k.QuestionQuestionToken) guard(binary.left, true, true);
      }
    } else if (node.kind === k.Block || node.kind === k.SourceFile) {
      // Statements before this one that leave early: `if (!user) return null;`. The
      // closest is pushed first, so that after reversing they read in source order.
      const exits: Ast.IfStatement[] = [];
      for (const statement of (node as Ast.Block).statements) {
        if (same(statement, child)) break;
        const conditional = statement as Ast.IfStatement;
        // One that left before the call that starts the query, in this block: it did not leave, the query started.
        if (statement.end <= meta.callStart && held(node)) continue;
        if (statement.kind === k.IfStatement && !conditional.elseStatement && exitsOf(mod, conditional.thenStatement)) exits.push(conditional);
        // Exits that ran before the query started did not stop it from starting.
        else if (statement.end > meta.callStart && mayLeave(mod, statement)) unmodeled = statement;
        if (statement.end > meta.callStart) before.push(statement);
      }
      for (const exit of exits.reverse()) guard(exit.expression, false);
    } else if (isConditionalStatement(mod, node, child)) {
      unmodeled = node;
    }
  }
  // Reads outside the function that starts the query cannot be tied to its guards.
  if (meta.boundary && !node) return undefined;
  return { hoisted: hoisted.reverse(), blocked, blockedWhen, unmodeled, before };
}

