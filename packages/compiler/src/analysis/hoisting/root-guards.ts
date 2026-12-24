/**
 * Conditions that can be computed at the start (`flag && q.todos()`) and become `@include` variables.
 */
import type { HoistedGuard, OperationMeta, PagesMeta } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import type { Ast } from '../../checker/backend.ts';
import { DEFINE_QUERY } from '../../schema/codegen.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import type { Condition, FragmentIR, OperationIR, RootIR } from '../../ir.ts';
import { same } from '../../shared/node-keys.ts';
import { QuietCode } from './quiet-code.ts';

export abstract class RootGuards extends QuietCode {
  readonly operations: OperationIR[] = [];
  /** The guards each condition `conditionOf` builds tests, in the order they hold. */
  protected conjuncts = new Map<string, readonly string[]>();
  /** The variable name of a guard (`!!(shown.value)` → `shown`), by its text. */
  protected guardNames = new Map<string, string>();
  /** Where each guard is written (see `guardPart`), by its text. */
  protected guardSites = new Map<string, { start: number; end: number }[]>();
  /** The guards each `@include` variable of an operation or argument of a fragment tests, where they are written (see `guardSourcesOf`). */
  private guardVariables = new Map<RootIR, Map<string, { start: number; end: number }[]>>();
  /** The outermost node with exactly this range (in `OwnerGuards`). */
  protected abstract nodeAt(start: number, end: number): Ast.Node | undefined;
  /** The call a message says to compute a value before, by the kind of query: a feed's `startPages()`, `api.query()`, `startQuery()` (in `Assignments`). */
  protected abstract startName(pages: PagesMeta | undefined): string;

  /** One guard as tested where the query starts, remembering the name its variable gets. */
  protected guardPart(expression: Ast.Node, text: string, positive: boolean, nullish: boolean | undefined): string {
    const part = nullish ? `(${text}) == null` : `${positive ? '!!' : '!'}(${text})`;
    const name = nullish ? undefined : this.nameOfValue(expression);
    if (name !== undefined && !this.guardNames.has(part)) this.guardNames.set(part, `${positive ? '' : 'not_'}${name}`);
    const start = expression.getStart(this.sourceFile);
    let sites = this.guardSites.get(part);
    if (!sites) this.guardSites.set(part, (sites = []));
    if (!sites.some((site) => site.start === start)) sites.push({ start, end: expression.end });
    return part;
  }

  /**
   * Where the guards an `@include` variable of one of this module's operations, or a guard
   * argument of one of its fragments, tests are written, for `tactiql why`. None for a
   * variable that is not a guard of the operation itself (one a fragment's guard becomes, linked).
   */
  guardSourcesOf(root: string, variable: string): readonly { start: number; end: number; text: string }[] {
    const ir = this.operations.find((candidate) => candidate.name === root) ?? this.fragments.get(root);
    const sites = ir && this.guardVariables.get(ir)?.get(variable);
    return (sites ?? []).map((site) => ({ ...site, text: this.sourceText.slice(site.start, site.end) }));
  }

  /** Remembers where a guard of a fragment is written (see `guardSourcesOf`). */
  protected noteFragmentGuard(fragment: FragmentIR, key: string, node: Ast.Node): void {
    let byKey = this.fragmentGuardSites.get(fragment);
    if (!byKey) this.fragmentGuardSites.set(fragment, (byKey = new Map()));
    let sites = byKey.get(key);
    if (!sites) byKey.set(key, (sites = []));
    const start = node.getStart(this.sourceFile);
    if (!sites.some((site) => site.start === start)) sites.push({ start, end: node.end });
  }

  /** Records the guards a variable (an operation's) or argument (a fragment's) tests (see `guardSourcesOf`). */
  protected noteGuardVariable(root: RootIR, name: string, sites: readonly { start: number; end: number }[]): void {
    let byName = this.guardVariables.get(root);
    if (!byName) this.guardVariables.set(root, (byName = new Map()));
    const known = byName.get(name) ?? [];
    for (const site of sites) if (!known.some((other) => other.start === site.start)) known.push(site);
    byName.set(name, known.sort((a, b) => a.start - b.start));
  }

  /**
   * The condition under which an access runs, as far as it can be decided where the
   * query starts. Guards that depend on later values are dropped, which only ever
   * widens the condition, so the data is there whenever the access happens.
   */
  protected conditionOf(access: Ast.Node, root: RootIR): Condition {
    if (root.kind !== 'operation') return this.fragmentCondition(access, root);
    // Mutations and subscriptions start when they are called; there is no earlier
    // moment at which a guard could be decided.
    if (root.operation !== 'query') return null;
    const guards = this.guardsOnPath(access, root, false);
    // A guard that could throw where the query starts is dropped, which widens.
    const known = new Set<string>();
    const parts: string[] = [];
    const add = (expression: Ast.Node, positive: boolean, nullish: boolean | undefined): void => {
      // `a && b` holding is `a` and `b` holding (and `a || b` failing, both failing): one
      // guard each, so `if (a) if (b)` and `a && b &&` give the same condition.
      const inner = this.skipOuter(expression);
      const operator = inner.kind === this.kind.BinaryExpression ? (inner as Ast.BinaryExpression).operatorToken.kind : undefined;
      if (!nullish && operator === (positive ? this.kind.AmpersandAmpersandToken : this.kind.BarBarToken)) {
        add((inner as Ast.BinaryExpression).left, positive, nullish);
        add((inner as Ast.BinaryExpression).right, positive, nullish);
        return;
      }
      const text = this.totalText(expression, known);
      if (text === undefined) return;
      parts.push(this.guardPart(expression, text, positive, nullish));
      if (positive && !nullish) for (const ref of this.testedReferences(expression)) known.add(ref);
    };
    for (const { expression, positive, nullish } of guards?.hoisted ?? []) add(expression, positive, nullish);
    if (!parts.length) return null;
    const condition = parts.join(' && ');
    this.conjuncts.set(condition, parts);
    return new Set([condition]);
  }

  /**
   * A root field read under a guard that cannot be evaluated where the query starts is
   * fetched regardless (see `conditionOf`): the query is sent even when the guard is
   * false. Said as a warning when the guard could be computed before the query starts
   * (it uses nothing that exists only after: a call, say), with how.
   */
  protected checkRootGuard(access: Ast.Node, operation: OperationIR, field: string): void {
    if (operation.operation !== 'query' || field === '__typename') return;
    const blocked = this.guardsOnPath(access, operation, false)?.blocked;
    if (!blocked) return;
    const meta = this.operationMeta.get(operation)!;
    // A guard on query data, or on values computed after the query starts, cannot move before it;
    // one that is written after the start must not (its value at the read is what counts). What
    // can move is a call of values that exist when the query starts.
    if (!this.movableCall(blocked, meta)) return;
    const guard = this.text(blocked);
    const fix = meta.pages?.kind === 'definition'
      ? `Make it part of the definition's argument, (query, { ok }) => (ok ? ... : ...), and compute it where "${meta.pages.name ?? DEFINE_QUERY}" is run ` +
        `(startQuery(${meta.pages.name ?? DEFINE_QUERY}, { ok: ${guard} })), so the query sends nothing when no root field is read.`
      : `Assign it to a const before ${this.startName(meta.pages)} (const ok = ${guard};) and test that, so the query sends nothing when no root field is read.`;
    this.report('warning', codes.rootGuardNotDecided, blocked,
      `"${guard}" cannot be decided when the query starts, so "${field}" is fetched regardless: ${operation.name} is sent even when ` +
      `it is false. ${fix}`);
  }

  /** Whether a guard is a call of values that exist when the query starts: one that could move before it (see `checkRootGuard`). */
  private movableCall(guard: Ast.Node, meta: OperationMeta): boolean {
    let movable = true;
    let call = false;
    const visit = (node: Ast.Node) => {
      if (!movable) return;
      if (node.kind === this.kind.CallExpression || node.kind === this.kind.NewExpression) call = true;
      if (node.kind === this.kind.Identifier) {
        const declaration = this.declarationOf(node);
        if (declaration && declaration.getSourceFile().fileName === this.file && meta.boundary && within(declaration, meta.boundary) &&
          declaration.end > meta.callStart) movable = false;
      }
      if (!this.isFunctionBoundary(node)) node.forEachChild(visit);
    };
    visit(guard);
    return movable && call;
  }

  /**
   * TACTIQL1101's advice for a guard at a range of an operation's function: undefined unless it
   * is a call that could move before the query starts; else how to write it (see `checkRootGuard`).
   */
  movableGuardFix(operation: OperationIR, start: number, end: number): string | undefined {
    const meta = this.operationMeta.get(operation);
    const node = this.nodeAt(start, end);
    if (!meta || !node || !this.movableCall(node, meta)) return undefined;
    const guard = this.text(node);
    return meta.pages?.kind === 'definition'
      ? `Make it part of the definition's argument, (query, { ok }) => (ok ? ... : ...), and compute it where "${meta.pages.name ?? DEFINE_QUERY}" is run ` +
        `(startQuery(${meta.pages.name ?? DEFINE_QUERY}, { ok: ${guard} })), so it is @include.`
      : `Assign it to a const before ${this.startName(meta.pages)} (const ok = ${guard};) and test that, so it is @include: fetched only while it holds.`;
  }

  /**
   * The guards on the way from an access up to the function that starts the query,
   * outermost first: branches of `if`, `?:`, `&&`, `||` and `??`, and early exits
   * before it (`if (!user) return null;`). `hoisted` are those that can be evaluated
   * where the query starts; `blocked` is the first that cannot. `unmodeled` is the
   * outermost statement that decides whether the access runs in a way that is not a
   * guard: a loop, `try`, a `switch` case, an exit after the query starts that is not
   * an `if` of its own. A guard is only as good as the moment it runs, and code in a
   * nested function may run long after the query started, so unless
   * `throughFunctions` is set only array callbacks are seen through; undefined when
   * the walk cannot reach that function.
   */
  /**
   * Whether a node holds the call that starts the query (`meta.callStart`): a branch that does
   * was taken when the query started, so what guards it is no condition of the query.
   */
  protected heldAtStart(meta: OperationMeta): (node: Ast.Node) => boolean {
    return (node) => node.getStart(this.sourceFile) <= meta.callStart && meta.callStart < node.end;
  }

  protected guardsOnPath(
    access: Ast.Node,
    operation: OperationIR,
    throughFunctions: boolean,
  ): { hoisted: HoistedGuard[]; blocked: Ast.Node | undefined; unmodeled: Ast.Node | undefined; before: Ast.Node[] } | undefined {
    const meta = this.operationMeta.get(operation)!;
    const k = this.kind;
    const hoisted: HoistedGuard[] = [];
    let blocked: Ast.Node | undefined;
    let unmodeled: Ast.Node | undefined;
    const before: Ast.Node[] = [];
    const guard = (expression: Ast.Node, positive: boolean, nullish?: true) => {
      // `if (!user) return` guards on `user`.
      expression = this.skipOuter(expression);
      while (!nullish && expression.kind === k.PrefixUnaryExpression && (expression as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
        positive = !positive;
        expression = this.skipOuter((expression as Ast.PrefixUnaryExpression).operand);
      }
      // `open && todo.done && <Details />` holding is each part holding: the parts the query can compute
      // are kept (`@include(if: $open)`), the others dropped, which only widens. Not when what it cannot
      // compute only tests that an object is there (`props && todo && ...`): that guard is kept whole, as before.
      if (!nullish && !this.canHoist(expression, operation, 'guard')) {
        const parts = this.partsOf(expression, positive);
        const lost = parts.filter((part) => !this.canHoist(this.skipOuter(part), operation, 'guard'));
        if (parts.length > 1 && lost.some((part) => !this.existenceTest(part))) {
          for (const part of parts.reverse()) {
            if (this.canHoist(this.skipOuter(part), operation, 'guard')) guard(part, positive);
            else blocked = expression; // (said as written: "ready && p.opts")
          }
          return;
        }
      }
      if (this.canHoist(expression, operation, 'guard')) hoisted.push(nullish ? { expression, positive, nullish } : { expression, positive });
      else blocked = expression; // the outermost one, since the walk goes outwards
    };

    let child = access;
    let node = access.parent;
    // A guard whose branch holds the call that starts the query held when it started: the query is no
    // more conditional on it than on anything else before it. Written into the call as a variable, its
    // expression would run a second time (a getter may answer otherwise: QA13 #16).
    const held = this.heldAtStart(meta);
    for (; node && !same(node, meta.boundary) && !same(node, meta.pages?.page) && !same(node, meta.pages?.next); child = node, node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node) && !throughFunctions) return undefined;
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
          if (statement.kind === k.IfStatement && !conditional.elseStatement && this.exits(conditional.thenStatement)) exits.push(conditional);
          // Exits that ran before the query started did not stop it from starting.
          else if (statement.end > meta.callStart && this.mayLeave(statement)) unmodeled = statement;
          if (statement.end > meta.callStart) before.push(statement);
        }
        for (const exit of exits.reverse()) guard(exit.expression, false);
      } else if (this.isConditionalStatement(node, child)) {
        unmodeled = node;
      }
    }
    // Reads outside the function that starts the query cannot be tied to its guards.
    if (meta.boundary && !node) return undefined;
    return { hoisted: hoisted.reverse(), blocked, unmodeled, before };
  }
}
