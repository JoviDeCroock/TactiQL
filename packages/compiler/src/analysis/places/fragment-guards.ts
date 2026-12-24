/**
 * Conditions around a fragment's reads (`todo.done && <Notes todo={todo} />`): which can be a variable of the query,
 * and which cannot, with the reason.
 */
import type { AmbientValueRead, FnNode, Guard, OperationMeta, WriteRule } from '../analysis-types.ts';
import { constant, joinParts, within } from '../analyze-functions.ts';
import type { Ast } from '../../checker/backend.ts';
import { ambientKey, defaultsKey, slotKey, walkSelectionSets, type ArgSlot, type ArgUse, type Condition, type FragmentIR, type OperationIR, type PassedFix, type PassedValue, type RootIR, type SelectionSet, type SlotDefaults } from '../../ir.ts';
import { truthy } from '../../shared/literal.ts';
import { same } from '../../shared/node-keys.ts';
import { RunOrder } from './run-order.ts';

/** The methods of a list that give their callback each item's index second. */
const ITEM_INDEX_METHODS = new Set(['map', 'flatMap', 'forEach', 'filter', 'some', 'every', 'find', 'findIndex']);

export abstract class FragmentGuards extends RunOrder {
  protected operationMeta = new Map<OperationIR, OperationMeta>();
  /** The function each fragment belongs to; its non-schema slots are fragment arguments. */
  protected fragmentFns = new Map<FragmentIR, FnNode>();
  private guards = new Map<FragmentIR, Map<string, Guard>>();
  /** Where each guard of a fragment is written, by its key (see `guardOf`). */
  protected fragmentGuardSites = new Map<FragmentIR, Map<string, { start: number; end: number }[]>>();
  /** The name of the operation variable an ambient value of a fragment becomes, added to the fragment's ambient values once per value and type (in `ArgumentSites`). */
  protected abstract ambientArgument(root: FragmentIR, read: AmbientValueRead, expression: Ast.Node, type: string, hint: string, expr?: string, guard?: boolean): string;
  /** TACTIQL1004 at a write, in the function reading a fragment's data, that runs while it renders and before an ambient value of it is read (`CFG.size = 64; user.avatar({ size: CFG.size })`) (in `ArgumentSites`). */
  protected abstract ambientWritten(expression: Ast.Node, root: FragmentIR): boolean;
  /** Schema data an argument is computed from (in `Assignments`). */
  protected abstract queryDataIn(expression: Ast.Node, depth?: number): Ast.Node | undefined;
  /** Whether an expression can be evaluated where the query starts: free of side effects, using only bindings that exist by then, and unchanged before the read (see `writtenAfter`) (in `HoistedArguments`). */
  protected abstract canHoist(expression: Ast.Node, operation: OperationIR, rule?: WriteRule): boolean;
  /** One guard as tested where the query starts, remembering the name its variable gets (in `RootGuards`). */
  protected abstract guardPart(expression: Ast.Node, text: string, positive: boolean, nullish: boolean | undefined): string;
  /** Whether a node holds the call that starts the query (`meta.callStart`): a branch that does was taken when the query started, so what guards it is no condition of the query (in `RootGuards`). */
  protected abstract heldAtStart(meta: OperationMeta): (node: Ast.Node) => boolean;
  /** A function literal passed to an array method (`todos.map(...)`), which runs it right away (in `PageParameters`). */
  protected abstract isArrayCallback(fn: Ast.Node): boolean;
  /** Whether `child` of `node` runs only under a condition that is not a guard: the body of a loop, a `switch` case, a `try` block (what throws there is caught) or `catch` clause, a labeled statement (it can be left with `break`) (in `PureCalls`). */
  protected abstract isConditionalStatement(node: Ast.Node, child: Ast.Node): boolean;
  /** The key fields printing selects in each set whatever the code reads (see `withKeys` in print.ts): a read of one behind a guard gets no variable, which would go unused. */
  protected abstract keyedFields(set: SelectionSet, inherited: readonly string[] | undefined): Map<SelectionSet, Set<string>>;
  /** Whether a statement may leave the code after it unrun: it returns, throws, or breaks out of or continues a loop around it (in `PureCalls`). */
  protected abstract mayLeave(statement: Ast.Node): boolean;
  /** Remembers where a guard of a fragment is written (see `guardSourcesOf`) (in `RootGuards`). */
  protected abstract noteFragmentGuard(fragment: FragmentIR, key: string, node: Ast.Node): void;
  /** Records the guards a variable (an operation's) or argument (a fragment's) tests (see `guardSourcesOf`) (in `RootGuards`). */
  protected abstract noteGuardVariable(root: RootIR, name: string, sites: readonly { start: number; end: number }[]): void;
  /** Source text of a value hoisted to where the query starts that does not throw there, though the code passing it may only run behind a guard (`p && <C s={p.s} />`) (in `PassedArguments`). */
  protected abstract totalText(expression: Ast.Node, tested?: ReadonlySet<string>, otherwise?: boolean): string | undefined;
  /** References an expression being truthy proves present (in `PassedArguments`). */
  protected abstract testedReferences(expression: Ast.Node): Set<string>;

  /**
   * Like `conditionOf` for a fragment: the innermost guard on the path from the access
   * up to the fragment function that is one of the function's own parameter slots.
   * Guards on anything else (query data, local state) are dropped, which widens.
   */
  protected fragmentCondition(access: Ast.Node, fragment: FragmentIR): Condition {
    // What a hook's caller, a context's reader or a definition's reader reads: a fragment of
    // no function, where only a condition every query can compute for itself is a guard.
    const fn = this.fragmentFns.get(fragment);
    if (!fn && !this.consumers.has(fragment)) return null;
    const k = this.kind;
    let child = access;
    for (let node = access.parent; node && !(fn && same(node, fn)); child = node, node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return null;
      let guard: string | undefined;
      if (node.kind === k.IfStatement) {
        const statement = node as Ast.IfStatement;
        if (same(child, statement.thenStatement)) guard = this.guardOf(fragment, fn, statement.expression, true);
        else if (same(child, statement.elseStatement)) guard = this.guardOf(fragment, fn, statement.expression, false);
      } else if (node.kind === k.ConditionalExpression) {
        const conditional = node as Ast.ConditionalExpression;
        if (same(child, conditional.whenTrue)) guard = this.guardOf(fragment, fn, conditional.condition, true);
        else if (same(child, conditional.whenFalse)) guard = this.guardOf(fragment, fn, conditional.condition, false);
      } else if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        if (same(child, binary.right)) {
          if (binary.operatorToken.kind === k.AmpersandAmpersandToken) guard = this.guardOf(fragment, fn, binary.left, true);
          else if (binary.operatorToken.kind === k.BarBarToken) guard = this.guardOf(fragment, fn, binary.left, false);
        }
      } else if (node.kind === k.Block) {
        // An exit before it: `if (!detailed) return null;` holds the rest of the block behind `detailed`.
        for (const statement of (node as Ast.Block).statements) {
          if (same(statement, child)) break;
          const exit = this.exitTest(statement);
          if (exit) guard = this.guardOf(fragment, fn, exit, false) ?? guard;
        }
      }
      if (guard) return new Set([guard]);
    }
    return null;
  }

  /** `if (test) return ...;` or `throw`, with no `else`: the test of an exit, after which the rest of the block runs only when it is false. */
  private exitTest(statement: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (statement.kind !== k.IfStatement || (statement as Ast.IfStatement).elseStatement) return undefined;
    let then: Ast.Node = (statement as Ast.IfStatement).thenStatement;
    if (then.kind === k.Block && (then as Ast.Block).statements.length === 1) then = (then as Ast.Block).statements[0]!;
    return then.kind === k.ReturnStatement || then.kind === k.ThrowStatement ? (statement as Ast.IfStatement).expression : undefined;
  }

  /** Registers the guard argument an expression stands for, if it is one. */
  private guardOf(fragment: FragmentIR, fn: FnNode | undefined, expression: Ast.Node, positive: boolean): string | undefined {
    const k = this.kind;
    let node = this.skipOuter(expression);
    while (node.kind === k.PrefixUnaryExpression && (node as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
      positive = !positive;
      node = this.skipOuter((node as Ast.PrefixUnaryExpression).operand);
    }
    if (node.kind === k.BinaryExpression) {
      // `a && b` being true means both are; `a || b` being false means both are.
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if ((positive && operator === k.AmpersandAmpersandToken) || (!positive && operator === k.BarBarToken)) {
        return this.guardOf(fragment, fn, binary.right, positive) ?? this.guardOf(fragment, fn, binary.left, positive);
      }
      return undefined;
    }
    const param = fn && this.slotOf(node, fn);
    if (!param) return this.ambientGuard(fragment, node, positive);
    const defaults = this.defaultsOf(node, param);
    if (defaults.at(-1)!.kind === 'dynamic') return undefined;
    const use: ArgUse = positive ? 'guard' : 'not';
    const slot: ArgSlot = { index: param.index, path: param.path };
    const key = `${use}:${slotKey(slot)}`;
    this.noteFragmentGuard(fragment, key, expression);
    let guards = this.guards.get(fragment);
    if (!guards) this.guards.set(fragment, (guards = new Map()));
    const existing = guards.get(key);
    if (!existing) guards.set(key, { slot, use, label: this.slotLabel(param), defaults });
    else if (existing.defaults && defaultsKey(existing.defaults) !== defaultsKey(defaults)) existing.defaults = undefined;
    return key;
  }

  /**
   * A guard on an ambient value (`currency.value === 'EUR' && ...`): an `@include` every
   * operation computes for itself. Undefined (which widens) for anything else, and for a
   * context read of a definition's data, which cannot read one.
   */
  private ambientGuard(fragment: FragmentIR, node: Ast.Node, positive: boolean): string | undefined {
    const read = this.ambientOf(node);
    if (!read || 'fail' in read) return undefined;
    // A live query's own signals (`current.loading.value`) are not values its operation can
    // be started with: they change with its answer. A read behind them is selected regardless.
    if (this.readsLive(node, 0)) return undefined;
    if (read.contexts.length && this.definitionConsumers.has(fragment)) return undefined;
    const key = `ambient:${positive}:${ambientKey({ ...read, type: 'Boolean!' })}`;
    this.noteFragmentGuard(fragment, key, node);
    let guards = this.guards.get(fragment);
    if (!guards) this.guards.set(fragment, (guards = new Map()));
    if (!guards.has(key)) {
      guards.set(key, { slot: { index: -1, path: [] }, use: positive ? 'guard' : 'not', label: '', defaults: [], ambient: { read, node, positive } });
    }
    return key;
  }

  private guardArgument(fragment: FragmentIR, guard: Guard, defaults: SlotDefaults): string {
    const key = slotKey(guard.slot);
    const existing = fragment.arguments.find((arg) => arg.use === guard.use && slotKey(arg.slot) === key);
    if (existing) return existing.name;
    const hasValue = fragment.arguments.some((arg) => arg.use === 'value' && slotKey(arg.slot) === key);
    const base = guard.use === 'not' ? `not_${guard.label}` : hasValue ? `has_${guard.label}` : guard.label;
    const name = this.argumentName(fragment, base);
    const leaf = defaults.at(-1)!;
    const value = leaf.kind === 'literal' && truthy(leaf.value);
    const fallback = constant(String(guard.use === 'guard' ? value : !value));
    fragment.arguments.push({ name, slot: guard.slot, use: guard.use, type: 'Boolean!', default: fallback, defaults });
    return name;
  }

  /** Turns guards into `@include` arguments once all reads of a fragment are known. */
  protected finalizeFragment(fragment: FragmentIR): void {
    const guards = this.guards.get(fragment);
    const argument = (cond: Condition): string | undefined => {
      const name = guardArgument(cond);
      if (name !== undefined) this.noteGuardVariable(fragment, name, this.fragmentGuardSites.get(fragment)?.get([...cond!][0]!) ?? []);
      return name;
    };
    const guardArgument = (cond: Condition): string | undefined => {
      // A field carries one guard argument; reads behind different guards widen.
      if (!cond || cond.size !== 1 || !guards) return undefined;
      const guard = guards.get([...cond][0]!);
      if (guard?.ambient) {
        const { read, node, positive } = guard.ambient;
        if (this.ambientWritten(node, fragment)) return undefined;
        const template = joinParts([positive ? '!!(' : '!(', ...read.template, ')']);
        const text = `${positive ? '!!' : '!'}(${this.text(node)})`;
        return this.ambientArgument(fragment, { ...read, template }, node, 'Boolean!', (positive ? '' : 'not_') + (this.nameOfValue(node) ?? 'shown'), text, true);
      }
      if (!guard || !guard.defaults) return undefined;
      return this.guardArgument(fragment, guard, guard.defaults);
    };
    const keyed = this.keyedFields(fragment.set, []);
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
  protected isTimely(site: Ast.Node, root: RootIR): boolean {
    const boundary = root.kind === 'operation' ? this.operationMeta.get(root)?.boundary : this.fragmentFns.get(root);
    if (boundary && !within(site, boundary)) return false;
    // The functions of `startPages()` run once per page, with what the page was requested with.
    const pages = root.kind === 'operation' ? this.operationMeta.get(root)?.pages : undefined;
    for (let node = site.parent; node && !same(node, boundary) && !same(node, pages?.page) && !same(node, pages?.next); node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return false;
    }
    return true;
  }

  /**
   * `<Avatar size={32} {...rest} />` → `<Avatar {...rest} size={32} />`: a prop (or an
   * object's property) moved after the spread that may override it, so it is the one passed.
   */
  protected moveAfterFix(name: string, at: Ast.Node, spread: Ast.Node, list: readonly Ast.Node[]): PassedFix | undefined {
    const k = this.kind;
    const next = list[list.findIndex((each) => same(each, at)) + 1];
    if (!next) return undefined;
    const jsx = at.kind === k.JsxAttribute;
    return {
      description: `Pass "${name}" after the spread`,
      edits: [
        { file: this.file, start: at.getStart(this.sourceFile), end: next.getStart(this.sourceFile), text: '' },
        { file: this.file, start: spread.end, end: spread.end, text: `${jsx ? ' ' : ', '}${this.text(at)}` },
      ],
    };
  }

  /**
   * What a value passed for a fragment argument is computed from that no query knows where it starts: an index a list's
   * method gives each item (`i` of `todos.map((t, i) => ...)`), or data of the query (`todo.text.length`).
   */
  protected lateFrom(node: Ast.Node): { kind: 'data' | 'index'; text: string; method?: string } | undefined {
    const k = this.kind;
    let index: { kind: 'index'; text: string; method?: string } | undefined;
    const visit = (each: Ast.Node): void => {
      if (index || this.isFunctionLiteral(each)) return;
      if (each.kind === k.Identifier) {
        const declaration = this.declarationOf(each);
        const fn = declaration?.kind === k.Parameter ? declaration.parent : undefined;
        const call = fn && this.isFunctionLiteral(fn) ? fn.parent : undefined;
        const member = call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments[0] === fn ? this.calleeMember((call as Ast.CallExpression).expression) : undefined;
        if (member?.name && ITEM_INDEX_METHODS.has(member.name) && (fn as Ast.ArrowFunction).parameters.indexOf(declaration as Ast.ParameterDeclaration) === 1) {
          index = { kind: 'index', text: (each as Ast.Identifier).text, method: member.name };
        }
        return;
      }
      each.forEachChild(visit);
    };
    visit(node);
    if (index) return index;
    const data = this.queryDataIn(node);
    if (!data) return undefined;
    // (The read as written here, or the name of this module that holds the data: `todo` of `const todo = startQuery().todo(...)`.)
    if (data.pos >= node.pos && data.end <= node.end) return { kind: 'data', text: this.text(data) };
    let holder: Ast.Node | undefined;
    const name = (each: Ast.Node): void => {
      if (holder || this.isFunctionLiteral(each)) return;
      if (each.kind === k.Identifier && this.queryDataIn(each)) holder = each;
      else each.forEachChild(name);
    };
    name(node);
    return { kind: 'data', text: this.text(holder ?? data) };
  }

  protected unknownPassed(reason: 'cloned' | 'late' | 'local' | 'spread' | 'computed' | 'written' | 'throws' | 'definition', node: Ast.Node): Extract<PassedValue, { kind: 'unknown' }> {
    return { kind: 'unknown', reason, text: this.text(node), start: node.getStart(this.sourceFile), end: node.end };
  }

  /**
   * The guards on the way from a call up to the function that starts the query, for
   * values the call passes that are hoisted to where the query starts: the ones that
   * can be hoisted as well, as one condition, and whether any other might be about
   * the value (a guard on query data cannot be: the value is read before the data).
   */
  protected hoistContext(site: Ast.Node, operation: OperationIR): { when: string | undefined; unsure: boolean; unmodeled: boolean; before?: Ast.Node[] } {
    const meta = this.operationMeta.get(operation)!;
    const k = this.kind;
    // One group per guard, innermost first; within a guard, the source's operand order,
    // since an earlier operand can be what makes a later one safe (`p.opts && p.opts.size > 0`).
    const groups: { node: Ast.Node; positive: boolean; nullish?: true }[][] = [];
    let unsure = false;
    let unmodeled = false;
    const before: Ast.Node[] = [];
    const atom = (expression: Ast.Node, positive: boolean, parts: { node: Ast.Node; positive: boolean; nullish?: true }[]): void => {
      let node = this.skipOuter(expression);
      while (node.kind === k.PrefixUnaryExpression && (node as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
        positive = !positive;
        node = this.skipOuter((node as Ast.PrefixUnaryExpression).operand);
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
      if (this.canHoist(node, operation, 'guard')) parts.push({ node, positive });
      else if (!this.isQueryData(node)) unsure = true;
    };
    const guard = (expression: Ast.Node, positive: boolean) => {
      const parts: { node: Ast.Node; positive: boolean }[] = [];
      atom(expression, positive, parts);
      groups.push(parts);
    };
    let child = site;
    let node = site.parent;
    // A guard whose branch holds the call that starts the query held when it started (see `guardsOnPath`).
    const held = this.heldAtStart(meta);
    for (; node && !same(node, meta.boundary) && !same(node, meta.pages?.page) && !same(node, meta.pages?.next); child = node, node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return { when: undefined, unsure: true, unmodeled: true };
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
            const left = this.skipOuter(binary.left);
            if (this.canHoist(left, operation, 'guard')) groups.push([{ node: left, positive: true, nullish: true }]);
            else unsure = true;
          }
        }
      } else if (node.kind === k.Block || node.kind === k.SourceFile) {
        // A way out after the query starts is not part of `when`.
        for (const statement of (node as Ast.Block).statements) {
          if (same(statement, child)) break;
          if (statement.end > meta.callStart && this.mayLeave(statement)) unmodeled = true;
          if (statement.end > meta.callStart) before.push(statement);
        }
      } else if (this.isConditionalStatement(node, child)) {
        unmodeled = true;
      }
    }
    if (meta.boundary && !node) unsure = true;
    // Outermost first; what an earlier operand proves present is not made optional later.
    const known = new Set<string>();
    const parts: string[] = [];
    for (const { node: guarded, positive, nullish } of groups.reverse().flat()) {
      const text = this.totalText(guarded, known);
      if (text === undefined) {
        unsure = true;
        continue;
      }
      parts.push(this.guardPart(guarded, text, positive, nullish));
      if (positive && !nullish) for (const ref of this.testedReferences(guarded)) known.add(ref);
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
  protected guardText(expression: Ast.Node): string | undefined {
    return this.totalText(expression);
  }

  /** Whether every name a guard reads holds schema data, which no hoisted value reads. */
  private isQueryData(expression: Ast.Node): boolean {
    const k = this.kind;
    let names = 0;
    let other = false;
    const visit = (node: Ast.Node) => {
      if (other) return;
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
        names++;
        if (!this.resolve(node).targets.length) other = true;
        return;
      }
      if (this.isCallLike(node) || this.isFunctionBoundary(node)) other = true;
      else node.forEachChild(visit);
    };
    visit(expression);
    return names > 0 && !other;
  }
}
