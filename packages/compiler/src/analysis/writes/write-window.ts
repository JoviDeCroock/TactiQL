/**
 * Which writes fall between the start and the read: exclusive branches, writes that leave before, objects that never
 * escape.
 */
import type { FieldSite, FnNode, OperationMeta, Place, StaleWrite, WriteRule } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { INDEX_NAME, NO_NAMES } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import type { PropertyNames } from '../../checker/facts.ts';
import { ANY_NAMES } from '../field-writes.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isFunctionBoundary, literalKey, skipOuter, textOf } from '../syntax-helpers.ts';
import { functionOf } from '../fragment-arguments.ts';
import { declarationOf, symbolAt, symbolReferences, typeAt } from '../checker-access.ts';
import { isAssignment } from '../bindings/assignments.ts';
import { mayBeObject, resumesAfter } from '../places/defaults.ts';
import { chainOf } from '../places/aliases.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { inLoop, inRender, isSignalWrite, runsAfterRender, unusedBefore } from '../places/run-order.ts';
import { codeLine, placeOf } from '../places/storage.ts';
import { fieldSitesIn, namedBy, overlap, readRoots } from '../places/field-sites.ts';
import { lineOf } from '../resolution/lost-reads.ts';

/**
 * Whether a local object (`const o = { ... }` in `boundary`) never escaped: every use is
 * a property of it read or written there, never the object (or one inside it) handed on,
 * stored, returned, or used in a function made there. With `path` (the names read below
 * it, `settings.on`), the objects on the way must be made in its literal too, never
 * replaced, and each name read a property it holds, not a getter: an object held
 * elsewhere, or what a getter reads, may change as anything else may.
 */
export function neverEscaped(mod: ModuleAnalysis, declaration: Ast.Node | undefined, boundary: Ast.Node, path: readonly string[] = []): boolean {
  const k = mod.kind;
  if (!declaration || declaration.kind !== k.VariableDeclaration) return false;
  const key = keyOf(declaration);
  const known = mod.escapes.get(key);
  if (known !== undefined) return !known && ownedPath(mod, declaration as Ast.VariableDeclaration, path);
  const variable = declaration as Ast.VariableDeclaration;
  const initializer = variable.initializer && skipOuter(mod, variable.initializer);
  let escaped = !initializer || (initializer.kind !== k.ObjectLiteralExpression && initializer.kind !== k.ArrayLiteralExpression) ||
    variable.name.kind !== k.Identifier || !same(functionOf(mod, declaration), boundary);
  const symbol = escaped ? undefined : symbolAt(mod, variable.name);
  if (!escaped && !symbol) escaped = true;
  const replaced: string[][] = [];
  if (!escaped) {
    for (const handle of symbolReferences(mod, symbol!)) {
      const use = handle.resolve();
      if (!use || same(use, variable.name)) continue;
      if (!same(functionOf(mod, use), boundary)) { escaped = true; break; }
      let top: Ast.Node = use;
      while (top.parent && (top.parent.kind === k.PropertyAccessExpression || top.parent.kind === k.ElementAccessExpression) &&
        same((top.parent as Ast.PropertyAccessExpression).expression, top)) top = top.parent;
      if (same(top, use)) { escaped = true; break; }
      const parent = top.parent;
      const written = parent && isAssignment(mod, parent) && same(parent.left, top);
      const called = parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).expression, top);
      if (called || (!written && mayBeObject(mod, typeAt(mod, top)))) { escaped = true; break; }
      if (written) replaced.push(chainOf(mod, top).steps);
    }
  }
  mod.escapes.set(key, escaped);
  mod.replacedPaths.set(key, replaced);
  return !escaped && ownedPath(mod, variable, path);
}

/**
 * Whether each name of `path` read below a local object is a property its literal
 * holds (not a getter), with an object made in the literal at each step on the way
 * (`{ settings: { on } }`, not `{ settings }`), and no write puts another there.
 */
function ownedPath(mod: ModuleAnalysis, variable: Ast.VariableDeclaration, path: readonly string[]): boolean {
  const k = mod.kind;
  let value = skipOuter(mod, variable.initializer!);
  for (const [index, step] of path.entries()) {
    let next: Ast.Node | undefined;
    if (value.kind === k.ObjectLiteralExpression) {
      const properties = (value as Ast.ObjectLiteralExpression).properties;
      // A spread or a name not written may be the one: what it holds is not known.
      if (properties.some((property) => property.kind === k.SpreadAssignment || nameOfProperty(mod, (property as Ast.PropertyAssignment).name) === undefined)) return false;
      const property = properties.findLast((candidate) => nameOfProperty(mod, (candidate as Ast.PropertyAssignment).name) === step);
      if (property && property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return false;
      next = property?.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : property;
      if (!property && index < path.length - 1) return false;
    } else if (value.kind === k.ArrayLiteralExpression && INDEX_NAME.test(step)) {
      const elements = (value as Ast.ArrayLiteralExpression).elements;
      if (elements.slice(0, Number(step) + 1).some((element) => element.kind === k.SpreadElement)) return false;
      next = elements[Number(step)];
    } else if (index < path.length - 1) {
      return false;
    }
    if (index === path.length - 1) break;
    if (!next || next.kind === k.ShorthandPropertyAssignment) return false;
    value = skipOuter(mod, next);
    if (value.kind !== k.ObjectLiteralExpression && value.kind !== k.ArrayLiteralExpression) return false;
  }
  // `o.settings = other`: from then on, an object held elsewhere.
  const objects = path.slice(0, -1);
  const replaced = mod.replacedPaths.get(keyOf(variable)) ?? [];
  return !replaced.some((steps) => steps.length <= objects.length && steps.every((step, index) => step === '*' || step === objects[index]));
}

/** Whether a reference is read in the function that starts the query, once (not in a loop or a function made there). */
export function readOnce(mod: ModuleAnalysis, reference: Ast.Node, meta: OperationMeta): boolean {
  const boundary = meta.boundary;
  return !!boundary && same(functionOf(mod, reference), boundary) && !inLoop(mod, reference, boundary);
}

/**
 * Whether a write may run between the start of the query and `reference`: not before
 * the start, nor, for a reference read once, after it or on a way out of the function
 * before it; a function made there runs before the read only if it is used before it.
 */
export function inWindow(mod: ModuleAnalysis, site: FieldSite, reference: Ast.Node, meta: OperationMeta, once: boolean, rule: WriteRule): boolean {
  const boundary = meta.boundary;
  if (site.resumes && resumesAfter(mod, site.resumes, reference)) return false;
  const owner = functionOf(mod, site.site);
  const inside = owner ? same(owner, boundary) : !boundary;
  // For a fragment's own function (see `ambientWritten`), what runs after rendering is not in the window.
  // Writes elsewhere in the module run there only through a call, which is a site of its own.
  if (meta.render && boundary && (!within(site.site, boundary) || runsAfterRender(mod, site.at, boundary))) return false;
  if (inside && !site.later) {
    if (site.site.pos < meta.callStart) return false;
    if (once && (site.site.pos >= reference.end || exclusive(mod, site.site, reference, boundary!))) return false;
    // Leaving what the read is in, and every loop around it, holds on any round of a loop.
    if (boundary && same(functionOf(mod, reference), boundary) && leavesBefore(mod, site.site, reference, boundary)) return false;
  }
  // A write in an event handler or an effect runs after rendering, so after a read made
  // while rendering: a guard read there is decided by then, as for a call there (see
  // `windowCallsIn`). A signal written there renders the component again, which starts
  // the query again with the new value; an argument of anything else stays an error.
  if (!inside && boundary && (rule === 'guard' || isSignalWrite(mod, site)) && inRender(mod, reference, boundary) && runsAfterRender(mod, site.site, boundary)) return false;
  return inside || !once || !unusedBefore(mod, site.site, boundary!, reference, rule);
}

/**
 * Whether a write reaches only some of the elements or properties its place names with
 * `*`: through a key the compiler cannot name that is not the key of a `for...in` or
 * `for...of` loop (`rows[index]`), or under a condition in the callback or loop that
 * runs it for each element (`map((row, j) => { if (j > 0) row.n++; })`).
 */
export function partialWrite(mod: ModuleAnalysis, site: FieldSite): boolean {
  const k = mod.kind;
  const at = site.at;
  const written = isAssignment(mod, at) ? at.left
    : at.kind === k.PrefixUnaryExpression || at.kind === k.PostfixUnaryExpression ? (at as Ast.PrefixUnaryExpression).operand
    : at.kind === k.DeleteExpression ? (at as Ast.DeleteExpression).expression
    : undefined;
  if (!written) return false;
  for (let node = skipOuter(mod, written); ; ) {
    if (node.kind === k.ElementAccessExpression) {
      const key = skipOuter(mod, (node as Ast.ElementAccessExpression).argumentExpression);
      if (literalKey(mod, key) === undefined) {
        const declaration = key.kind === k.Identifier ? declarationOf(mod, key) : undefined;
        const loop = declaration?.parent?.parent;
        const each = declaration?.kind === k.VariableDeclaration && (loop?.kind === k.ForInStatement || loop?.kind === k.ForOfStatement);
        if (!each) return true;
      }
      node = skipOuter(mod, (node as Ast.ElementAccessExpression).expression);
    } else if (node.kind === k.PropertyAccessExpression || node.kind === k.NonNullExpression) {
      node = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
    } else break;
  }
  // A condition between the write and the function or loop that runs it per element.
  let child: Ast.Node = at;
  for (let node = at.parent; node && !same(node, site.site); child = node, node = node.parent) {
    if (isFunctionBoundary(mod, node) || node.kind === k.ForOfStatement || node.kind === k.ForInStatement) return false;
    if (node.kind === k.IfStatement && !same((node as Ast.IfStatement).expression, child)) return true;
    if (node.kind === k.ConditionalExpression && !same((node as Ast.ConditionalExpression).condition, child)) return true;
    if (node.kind === k.CaseClause || node.kind === k.DefaultClause || node.kind === k.CatchClause) return true;
    if (node.kind === k.BinaryExpression && same((node as Ast.BinaryExpression).right, child)) {
      const operator = (node as Ast.BinaryExpression).operatorToken.kind;
      if (operator === k.AmpersandAmpersandToken || operator === k.BarBarToken || operator === k.QuestionQuestionToken) return true;
    }
  }
  return false;
}

/**
 * Whether `site` and `reference` are on two branches of one choice, so that one run of
 * the function never runs both: the two sides of an `if` or of a conditional (`c ? a : b`).
 */
function exclusive(mod: ModuleAnalysis, site: Ast.Node, reference: Ast.Node, boundary: Ast.Node): boolean {
  const k = mod.kind;
  for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
    if (!within(reference, node)) continue;
    if (node.kind === k.IfStatement) {
      const { thenStatement, elseStatement } = node as Ast.IfStatement;
      if (!elseStatement) return false;
      return (within(site, thenStatement) && within(reference, elseStatement)) || (within(site, elseStatement) && within(reference, thenStatement));
    }
    if (node.kind === k.ConditionalExpression) {
      const { whenTrue, whenFalse } = node as Ast.ConditionalExpression;
      return (within(site, whenTrue) && within(reference, whenFalse)) || (within(site, whenFalse) && within(reference, whenTrue));
    }
    return false;
  }
  return false;
}

/**
 * Whether every way on from `site` leaves the function before `reference`: `site` is
 * in a block that `reference` is not in, and a `return` or `throw` follows it at the
 * block's own level, or a `break` out of a statement that holds `reference` and no
 * loop around it (one out of a statement that does not hold it goes on after that
 * statement, as if `site` were its last). Not past a `continue`, which goes round
 * again, nor inside a `try`, whose `finally` or `catch` may still read.
 */
function leavesBefore(mod: ModuleAnalysis, site: Ast.Node, reference: Ast.Node, boundary: Ast.Node): boolean {
  const k = mod.kind;
  for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
    if (node.kind !== k.TryStatement) continue;
    // A write in `finally` runs as the `try` is left: when every way out of its block
    // and its `catch` leaves the function, it is followed by nothing but that; else it
    // goes on after the `try` statement.
    const statement = node as Ast.TryStatement;
    if (!statement.finallyBlock || !within(site, statement.finallyBlock) || within(reference, node)) return false;
    const leaves = (block: Ast.Block | undefined) =>
      !!block && block.statements.some((child) => child.kind === k.ReturnStatement || child.kind === k.ThrowStatement);
    if (leaves(statement.tryBlock) && (!statement.catchClause || leaves(statement.catchClause.block))) return true;
    return leavesBefore(mod, node, reference, boundary);
  }
  let child = site;
  for (let parent = site.parent; parent && !same(parent, boundary); child = parent, parent = parent.parent) {
    if (within(reference, parent)) return false;
    if (parent.kind !== k.Block && parent.kind !== k.CaseClause && parent.kind !== k.DefaultClause) continue;
    const statements = (parent as Ast.Block).statements;
    const at = statements.findIndex((statement) => same(statement, child));
    if (at < 0) continue;
    const jump = statements.slice(at).find((statement) => statement.kind === k.ReturnStatement || statement.kind === k.ThrowStatement ||
      statement.kind === k.BreakStatement || statement.kind === k.ContinueStatement);
    if (!jump) continue;
    if (jump.kind === k.ReturnStatement || jump.kind === k.ThrowStatement) return true;
    const target = jump.kind === k.BreakStatement ? breakTarget(mod, jump as Ast.BreakStatement) : undefined;
    if (!target) return false;
    if (within(reference, target)) return !inLoop(mod, target, boundary);
    // On after the statement it leaves, as if `site` were its last.
    parent = target;
  }
  return false;
}

/** The statement a `break` leaves: the one with its label, or the innermost loop or `switch` around it. */
function breakTarget(mod: ModuleAnalysis, jump: Ast.BreakStatement): Ast.Node | undefined {
  const k = mod.kind;
  const label = jump.label?.text;
  for (let node = jump.parent; node && !isFunctionBoundary(mod, node); node = node.parent) {
    if (label !== undefined) {
      if (node.kind === k.LabeledStatement && (node as Ast.LabeledStatement).label.text === label) return node;
    } else if (node.kind === k.ForStatement || node.kind === k.ForInStatement || node.kind === k.ForOfStatement ||
      node.kind === k.WhileStatement || node.kind === k.DoStatement || node.kind === k.SwitchStatement) {
      return node;
    }
  }
  return undefined;
}

/** Where a write lands (see `placeOf`), or undefined: on an object the compiler cannot name. */
export function sitePlace(mod: ModuleAnalysis, site: FieldSite): Place | undefined {
  if (site.place) return site.place;
  return site.receiver ? placeOf(mod, site.receiver, site.path ?? []) : undefined;
}

/**
 * The name a write of `names` at `written` changes of the value read at `read`, both
 * below the same root (`*`: one the compiler cannot name), or undefined. On the way
 * to the read it changes the next step (`p.o = x` for `p.o.n`); at or below the value
 * read, a name inside it (`inside`: those of its type).
 */
export function pathWritten(mod: ModuleAnalysis, written: readonly string[], names: PropertyNames, read: readonly string[], inside: () => PropertyNames): string | undefined {
  const shared = Math.min(written.length, read.length);
  for (let index = 0; index < shared; index++) {
    const step = written[index]!;
    const other = read[index]!;
    if (step !== other && step !== '*' && other !== '*') return undefined;
  }
  if (written.length < read.length) {
    const step = read[written.length]!;
    return overlap(mod, names, step === '*' ? ANY_NAMES : namedBy(mod, step));
  }
  return overlap(mod, names, inside());
}

/** The names inside a value read, when it is an object: the variable sends all of it. */
export function namesInside(mod: ModuleAnalysis, reference: Ast.Node): PropertyNames {
  const type = typeAt(mod, skipOuter(mod, reference));
  return mayBeObject(mod, type) ? mod.facts.deepNames(type) : NO_NAMES;
}

/**
 * Whether `fn` changes what `reference` (`x`, `props.x`) holds, by the rule for an
 * argument (see `argumentWrite`), anywhere in it: the value is what the caller passed
 * when the function starts.
 */
export function reassignedIn(mod: ModuleAnalysis, fn: FnNode, reference: Ast.Node): boolean {
  if (!fn.body) return false;
  const node = skipOuter(mod, reference);
  const sites = fieldSitesIn(mod, fn).sites;
  if (!sites.length) return false;
  const roots = readRoots(mod, node);
  let read: Place | null | undefined;
  let inside: PropertyNames | undefined;
  for (const site of sites) {
    if (site.binding) {
      const declaration = declarationOf(mod, site.binding);
      if (declaration && roots.has(keyOf(declaration))) return true;
      continue;
    }
    if (site.assumed) continue;
    read ??= placeOf(mod, node) ?? null;
    const written = read && sitePlace(mod, site);
    if (!read || !written || written.root !== read.root) continue;
    if (pathWritten(mod, written.path, site.names, read.path, () => (inside ??= namesInside(mod, node))) !== undefined) return true;
  }
  return false;
}

/** What `writtenAfter` says about a write that makes an argument stale, for messages. */
export function describeStale(mod: ModuleAnalysis, stale: StaleWrite): string {
  const { reference, site, name, through } = stale;
  const runs = site.inner ? ` (it runs ${site.inner})` : '';
  const what = name === '*' ? 'a property it does not name' : `"${name}"`;
  // `count.peek` is read by calling it.
  const called = (node: Ast.Node) =>
    node.parent?.kind === mod.kind.CallExpression && same((node.parent as Ast.CallExpression).expression, node) ? node.parent : node;
  const changes = through ? `"${textOf(mod, through)}", which "${textOf(mod, called(reference))}" is computed from,` : `"${textOf(mod, called(reference))}"`;
  return `\`${codeLine(mod, site.at)}\` at line ${lineOf(mod, site.at)}${runs} changes ${changes} after that ` +
    `(it writes ${what}), so the value sent would be stale where it is read. ` +
    'Compute the final value first, pass it in as it should be sent, or change a copy ({ ...x }) instead.';
}

