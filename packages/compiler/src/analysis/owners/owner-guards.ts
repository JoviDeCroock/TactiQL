/**
 * The conditions a fragment's owner is rendered under, and what can be known of them where the query starts.
 */
import type { GuardContext, Slot } from '../analysis-results.ts';
import type { FnNode, ParamPath, Target } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { EMPTY } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { createSelectionSet, type FragmentIR, type RootIR } from '../../ir.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isFnNode, isFunctionBoundary, isFunctionLiteral, skipOuter, textOf } from '../syntax-helpers.ts';
import { functionName } from '../module-syntax.ts';
import { readAt } from '../provenance.ts';
import { declarationOf, signatureOf, typeAt } from '../checker-access.ts';
import { lineOf } from '../resolution/lost-reads.ts';
import { guardsOnPath } from '../hoisting/root-guards.ts';
import { isArrayCallback } from '../hoisting/page-parameters.ts';
import { ambientOf } from '../ambient-values.ts';
import { slotOf } from '../fragment-arguments.ts';
import { exitsOf } from '../hoisting/pure-calls.ts';
import { entryOf } from './entries.ts';
import { carriedAt } from './parameter-types.ts';
import { isSignalType } from '../queries-as-signals.ts';

/**
 * What `tactiql print --fields` says of the read at an offset: the function it is written
 * in, and a guard around it that its query cannot compute where it starts, so the field
 * is fetched whatever the guard says (`conditionOf` drops it for an operation, `guardOf`
 * for a fragment), with why. Asks only; records nothing.
 */
/**
 * The named functions around an offset, outermost first (`['TodoItem', 'onToggle']`): a
 * place in the module that moves only when the code there moves to another function, as
 * a line number moves with every line added above it. A function without a name (an
 * inline callback) adds nothing; one named as the function around it (`memo(function
 * TodoItem ...)` in `const TodoItem`) is named once.
 */
export function enclosingFunctions(mod: ModuleAnalysis, offset: number): string[] {
  let deepest: Ast.Node | undefined;
  const find = (node: Ast.Node): void => {
    if (offset < node.pos || offset >= node.end) return;
    deepest = node;
    node.forEachChild(find);
  };
  find(mod.sourceFile);
  const names: string[] = [];
  for (let node = deepest; node; node = node.parent) {
    if (!isFnNode(mod, node)) continue;
    const name = functionName(mod, node);
    if (name && names[0] !== name) names.unshift(name);
  }
  return names;
}

export function readContext(mod: ModuleAnalysis, offset: number, arguments_ = false): GuardContext {
  const read = readAt(mod, offset);
  if (!read) return { function: undefined, guards: [] };
  const access = nodeAt(mod, read.start, read.end);
  if (!access) return { function: undefined, guards: [] };
  return guardContext(mod, access, read.lands.map((land) => land.root), arguments_);
}

/**
 * The guards around the place a root spreads a fragment (`open && <Details todo={todo} />`,
 * a hook or function given the data), as `readContext` says them of a read: what is in
 * them is selected whatever they say, unless the document keeps them. A guard that is a
 * parameter of a fragment's function is in the list with `argument` (the fragment keeps it
 * as an argument; whether an operation does depends on what its caller passes).
 */
export function siteContext(mod: ModuleAnalysis, root: RootIR, start: number, end: number): GuardContext {
  const site = nodeAt(mod, start, end);
  if (!site) return { function: undefined, guards: [] };
  return guardContext(mod, site, [root], true);
}

/**
 * Why a guard (or a value passed for one) cannot be computed where a query starts: `query
 * data`, a local declared after the call that starts it, `a call`, a fragment's own state
 * (`start` undefined: in a fragment's function, where nothing is computed before).
 */
/**
 * A literal, or a module-level `const` (or a member of one, `SETTINGS.detailed`) of this module that
 * nothing assigns: a guard on it is the same in every query, never a guard the query drops.
 */
function moduleConstant(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  node = skipOuter(mod, node);
  if (node.kind === k.StringLiteral || node.kind === k.NumericLiteral || node.kind === k.TrueKeyword || node.kind === k.FalseKeyword ||
      node.kind === k.NullKeyword || node.kind === k.NoSubstitutionTemplateLiteral) return true;
  while (node.kind === k.PropertyAccessExpression) node = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
  if (node.kind !== k.Identifier) return false;
  const declaration = declarationOf(mod, node);
  if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== mod.sourceFile) return false;
  const list = declaration.parent;
  if (!list || !(list.flags & mod.host.backend.ast.NodeFlags.Const) || list.parent?.parent?.kind !== k.SourceFile) return false;
  // An object it holds that a write may change (`SETTINGS.detailed = false`) is not constant.
  const name = (declaration as Ast.VariableDeclaration).name;
  if (name.kind !== k.Identifier) return false;
  const text = (name as Ast.Identifier).text.replace(/\$/g, '\\$');
  return !new RegExp(`\\b${text}(\\.[\\w$]+)+\\s*(=[^=]|\\+\\+|--|[-+*/%&|^]=)`).test(mod.sourceFile.text);
}

function guardReason(mod: ModuleAnalysis, guard: Ast.Node, scope: Ast.Node | undefined, start: number | undefined): string {
  const k = mod.kind;
  let data = false;
  let call = false;
  let late: Ast.Node | undefined;
  const followed = new Set<Ast.Node>();
  const visit = (node: Ast.Node) => {
    if (readAt(mod, node.getStart(mod.sourceFile))) data = true;
    if (node.kind === k.CallExpression || node.kind === k.NewExpression) call = true;
    if (node.kind === k.Identifier) {
      // (`nodes.length`, of a list made from the data: no field read, and no state.)
      if (carriedAt(mod, node).length) data = true;
      const declaration = declarationOf(mod, node);
      // `const open = todo.done`: what it is computed from (query data stays query data, whatever it is named).
      if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer && declaration.getSourceFile() === mod.sourceFile &&
          (declaration as Ast.VariableDeclaration).name.kind === k.Identifier && !followed.has(declaration) && followed.size < 8) {
        followed.add(declaration);
        visit((declaration as Ast.VariableDeclaration).initializer!);
      }
      // (A parameter is not state declared later: a definition's argument, an item's index.)
      if (declaration && scope && declaration.kind !== k.Parameter && declaration.getSourceFile() === mod.sourceFile && within(declaration, scope) && (start === undefined || declaration.end > start)) {
        late ??= declaration;
      }
    }
    if (!isFunctionBoundary(mod, node)) node.forEachChild(visit);
  };
  visit(guard);
  if (data) return 'query data';
  if (late) return start === undefined ? 'local state' : `declared at line ${lineOf(mod, late)}, after ${startCallee(mod, start)}`;
  if (call) return 'a call';
  return start === undefined ? 'not a parameter or a value every query computes' : 'a value the query cannot compute where it starts';
}

/**
 * Why a value a root passes at a range (a fragment's guard argument, `detailed={todo.done}`)
 * cannot be computed where the query starts, as `guardReason` says it.
 */
export function passedReason(mod: ModuleAnalysis, root: RootIR, start: number, end: number): string | undefined {
  const node = nodeAt(mod, start, end);
  if (!node) return undefined;
  if (root.kind === 'operation') {
    const meta = mod.operationMeta.get(root);
    return meta ? guardReason(mod, node, meta.boundary, meta.callStart) : undefined;
  }
  return guardReason(mod, node, mod.fragmentFns.get(root), undefined);
}

/** The call that starts a query at an offset, as written: `startQuery()`. */
function startCallee(mod: ModuleAnalysis, start: number): string {
  for (const meta of mod.operationMeta.values()) if (meta.callStart === start) return `${textOf(mod, meta.call.expression)}()`;
  return 'the query starts';
}

/**
 * Where a spread's data is handed over, as a reader would name the place: the JSX element
 * whose attribute it is (its opening tag), the call it is an argument of, or itself.
 */
export function handedAt(mod: ModuleAnalysis, start: number, end: number): { start: number; end: number } {
  const k = mod.kind;
  const node = nodeAt(mod, start, end);
  if (!node) return { start, end };
  let up = node.parent;
  while (up && (up.kind === k.ParenthesizedExpression || up.kind === k.AsExpression || up.kind === k.NonNullExpression)) up = up.parent;
  if (up?.kind === k.JsxExpression) up = up.parent;
  if (up?.kind === k.JsxAttribute || up?.kind === k.JsxSpreadAttribute) {
    const element = up.parent?.parent;
    if (element && (element.kind === k.JsxSelfClosingElement || element.kind === k.JsxOpeningElement)) return { start: element.getStart(mod.sourceFile), end: element.end };
  }
  if (up?.kind === k.CallExpression && (up as Ast.CallExpression).arguments.some((argument) => skipOuter(mod, argument) === skipOuter(mod, node))) {
    return { start: up.getStart(mod.sourceFile), end: up.end };
  }
  return { start, end };
}

/** The outermost node with exactly this range. */
export function nodeAt(mod: ModuleAnalysis, start: number, end: number): Ast.Node | undefined {
  let found: Ast.Node | undefined;
  const find = (node: Ast.Node): void => {
    if (found || start < node.pos || end > node.end) return;
    if (node.getStart(mod.sourceFile) === start && node.end === end) {
      found = node;
      return;
    }
    node.forEachChild(find);
  };
  find(mod.sourceFile);
  return found;
}

function guardContext(mod: ModuleAnalysis, access: Ast.Node, roots: readonly RootIR[], arguments_ = false): GuardContext {
  const k = mod.kind;
  let fn: FnNode | undefined;
  for (let node = access.parent; node && !fn; node = node.parent) if (isFnNode(mod, node)) fn = node;
  const name = fn && functionName(mod, fn);
  // The function local state is looked for in: where the walk stops (see below).
  let scope: Ast.Node | undefined = fn;
  // Why a guard cannot be computed where the query starts, as the compiler tells them apart.
  const reason = (guard: Ast.Node, start: number | undefined): string => guardReason(mod, guard, scope, start);
  // A guard on whether an object is there, or which type it is, is none the query could
  // have kept: `if (!pokemon) return`, `todo.author && todo.author.name`, and narrowings
  // the document has as a type condition (`result.__typename === 'Todo'`, `'text' in result`).
  const { TypeFlags } = mod.host.backend.sync;
  const isObject = (node: Ast.Node) => {
    const type = typeAt(mod, skipOuter(mod, node));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const present = members.filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
    return present.length > 0 && present.every((member) => !!(member.flags & (TypeFlags.Object | TypeFlags.NonPrimitive | TypeFlags.Intersection)));
  };
  const onItself = (guard: Ast.Node): boolean => {
    let test = skipOuter(mod, guard);
    while (test.kind === k.PrefixUnaryExpression && (test as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) test = skipOuter(mod, (test as Ast.PrefixUnaryExpression).operand);
    if (test.kind === k.BinaryExpression) {
      const { left, right, operatorToken } = test as Ast.BinaryExpression;
      if (operatorToken.kind === k.AmpersandAmpersandToken || operatorToken.kind === k.BarBarToken) return onItself(left) && onItself(right);
      if (operatorToken.kind === k.InKeyword || operatorToken.kind === k.InstanceOfKeyword) return true;
      const sides = [skipOuter(mod, left), skipOuter(mod, right)];
      // A module constant compared (`MODE === 'full'`): the same in every query, nothing to keep.
      if (sides.every((side) => moduleConstant(mod, side))) return true;
      if (sides.some((side) => side.kind === k.PropertyAccessExpression && (side as Ast.PropertyAccessExpression).name.text === '__typename')) return true;
      const empty = sides.findIndex((side) => side.kind === k.NullKeyword || (side.kind === k.Identifier && (side as Ast.Identifier).text === 'undefined'));
      return empty >= 0 && isObject(sides[1 - empty]!);
    }
    // A type predicate (`isUser(result)`): the document's type condition (`... on User`).
    if (test.kind === k.CallExpression) {
      const signature = signatureOf(mod, test as Ast.CallExpression);
      const declaration = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration?.resolve() as Ast.SignatureDeclaration | undefined;
      if (declaration?.type?.kind === k.TypePredicate) return true;
    }
    // A module constant (`SETTINGS.detailed`): the same in every query, nothing to keep.
    if (moduleConstant(mod, test)) return true;
    return (test.kind === k.Identifier || test.kind === k.PropertyAccessExpression || test.kind === k.ElementAccessExpression) && isObject(test);
  };
  // Where the walk stops: the function that starts the query (or a definition's or page's
  // callback), or the fragment's function; the guards the compiler keeps by its own rules
  // (hoisted for an operation, a parameter or computed value for a fragment) are left out.
  const stops: Ast.Node[] = [];
  const kept: Ast.Node[] = [];
  const owners: FnNode[] = [];
  let start: number | undefined;
  let guarded = false;
  for (const root of roots) {
    if (root.kind === 'operation') {
      const meta = mod.operationMeta.get(root);
      if (root.operation !== 'query' || !meta) continue;
      guarded = true;
      start ??= meta.callStart;
      for (const stop of [meta.boundary, meta.pages?.page]) if (stop) stops.push(stop);
      for (const hoisted of guardsOnPath(mod, access, root, false)?.hoisted ?? []) kept.push(hoisted.expression);
      continue;
    }
    // What a definition's result is read for where it is fetched (`api.fetch(definition)`): the definition decides
    // none of the guards there, and the walk stops at the function that fetches it, as at a query's start.
    const reader = mod.definitionConsumers.has(root) ? mod.readerStarts.get(root)?.node : undefined;
    if (reader) {
      let fetcher: Ast.Node | undefined = reader.parent;
      while (fetcher && !isFnNode(mod, fetcher)) fetcher = fetcher.parent;
      if (!fetcher) continue;
      guarded = true;
      start ??= reader.getStart(mod.sourceFile);
      stops.push(fetcher);
      continue;
    }
    const owner = mod.fragmentFns.get(root);
    if (!owner) continue;
    guarded = true;
    stops.push(owner);
    owners.push(owner);
  }
  // A feed's next function decides the page parameter from the page it was given: its
  // reads are the feed's own, and so are its guards (`hasNextPage ? endCursor : null`).
  for (const meta of mod.operationMeta.values()) if (meta.pages?.next && within(access, meta.pages.next)) guarded = false;
  if (!guarded) return { function: name, guards: [] };
  scope = stops.find((stop) => within(access!, stop)) ?? fn;
  // A function on the way that is neither an array callback nor where the walk stops runs
  // apart from the query: a handler, a helper, a computed. How the entry names it.
  const nested = (node: Ast.Node) => isFunctionBoundary(mod, node) && !isArrayCallback(mod, node) && !stops.some((stop) => same(stop, node));
  const label = (fnNode: Ast.Node): string => {
    let up = fnNode.parent;
    while (up && (up.kind === k.ParenthesizedExpression || up.kind === k.AsExpression)) up = up.parent;
    if (up?.kind === k.JsxExpression && up.parent?.kind === k.JsxAttribute) return textOf(mod, (up.parent as Ast.JsxAttribute).name);
    if (up?.kind === k.CallExpression && (up as Ast.CallExpression).arguments.some((argument) => same(skipOuter(mod, argument), fnNode))) {
      return `the function passed to ${textOf(mod, (up as Ast.CallExpression).expression)}()`;
    }
    const own = isFnNode(mod, fnNode) ? functionName(mod, fnNode as FnNode) : undefined;
    return own ? `${own}()` : 'a callback';
  };
  const guards: GuardContext['guards'][number][] = [];
  let readIn: Ast.Node | undefined;
  const add = (guard: Ast.Node, positive: boolean, at: Ast.Node, switched = false, exit = false): void => {
    // `user && user.handle === 'ada'` holding is each part holding: the test of whether the object is there is none.
    const inner = skipOuter(mod, guard);
    if (inner.kind === k.BinaryExpression) {
      const operator = (inner as Ast.BinaryExpression).operatorToken.kind;
      if (operator === (positive ? k.AmpersandAmpersandToken : k.BarBarToken)) {
        add((inner as Ast.BinaryExpression).left, positive, at, false, exit);
        add((inner as Ast.BinaryExpression).right, positive, at, false, exit);
        return;
      }
    }
    if (onItself(guard)) return;
    const range = { start: guard.getStart(mod.sourceFile), end: guard.end };
    if (kept.some((expression) => expression.getStart(mod.sourceFile) >= range.start && expression.end <= range.end)) return;
    let around: Ast.Node | undefined;
    for (let node = at.parent; node && !stops.some((stop) => same(stop, node)); node = node.parent) if (!around && nested(node)) around = node;
    if (!around && !readIn) {
      // In a fragment's own function, a parameter or a value every query computes is kept (see `guardOf`).
      let test = skipOuter(mod, guard);
      while (test.kind === k.PrefixUnaryExpression && (test as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) test = skipOuter(mod, (test as Ast.PrefixUnaryExpression).operand);
      const owner = owners.find((each) => within(at, each));
      if (owner && test.kind !== k.BinaryExpression && ambientOf(mod, test)) return;
      const slot = owner && test.kind !== k.BinaryExpression ? slotOf(mod, test, owner) : undefined;
      if (slot) {
        if (arguments_) guards.push({ ...range, text: textOf(mod, guard), why: 'an argument of the fragment', positive, argument: true });
        return;
      }
    }
    let why = around ? `in ${label(around)}` : readIn ? `the read is in ${label(readIn)}` : reason(guard, owners.some((each) => within(at, each)) ? undefined : start);
    // A switch on a value the query could compute: the query keeps an `if` or `?:`, not a `case`.
    if (switched && (why === 'a value the query cannot compute where it starts' || why === 'not a parameter or a value every query computes')) why = 'tested by a switch case';
    guards.push({ ...range, text: textOf(mod, guard), why, positive, ...(exit ? { exit: true as const } : {}) });
  };
  // `(cond ? f : undefined)?.(x)`, `(cond ? todo : null)?.text`: what is reached only while `cond` holds (or does not).
  const optional = (node: Ast.Node): void => {
    if (node.kind !== k.CallExpression && node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return;
    if (!(node as Ast.CallExpression).questionDotToken) return;
    const callee = skipOuter(mod, (node as Ast.CallExpression).expression);
    if (callee.kind !== k.ConditionalExpression) return;
    const { condition, whenTrue, whenFalse } = callee as Ast.ConditionalExpression;
    const nullish = (branch: Ast.Node) => {
      const inner = skipOuter(mod, branch);
      return inner.kind === k.NullKeyword || (inner.kind === k.Identifier && (inner as Ast.Identifier).text === 'undefined') || inner.kind === k.VoidExpression;
    };
    if (nullish(whenFalse) && !nullish(whenTrue)) add(condition, true, node);
    else if (nullish(whenTrue) && !nullish(whenFalse)) add(condition, false, node);
  };
  optional(access);
  if (access.parent && same((access.parent as Ast.PropertyAccessExpression).name ?? access.parent, access)) optional(access.parent);
  let child: Ast.Node = access;
  for (let node = access.parent; node && !stops.some((stop) => same(stop, node)); child = node, node = node.parent) {
    if (nested(node)) {
      readIn ??= node;
      continue;
    }
    // The item of `list.filter((item) => item.done).map((item) => ...)`: only those the filter keeps.
    if (isFunctionLiteral(mod, node) && isArrayCallback(mod, node)) {
      let receiver = calleeMember(mod, (node.parent as Ast.CallExpression).expression)?.receiver;
      while (receiver && receiver.kind === k.CallExpression) {
        const filter = receiver as Ast.CallExpression;
        const member = calleeMember(mod, filter.expression);
        if (member?.name !== 'filter') break;
        const predicate = filter.arguments[0] && skipOuter(mod, filter.arguments[0]);
        const body = predicate && isFunctionLiteral(mod, predicate) ? (predicate as Ast.ArrowFunction).body : undefined;
        if (body && body.kind !== k.Block) add(body, true, node);
        receiver = member.receiver;
      }
      continue;
    }
    if (node.kind === k.CallExpression && (node as Ast.CallExpression).arguments.some((argument) => same(argument, child))) optional(node);
    if (node.kind === k.CaseClause || node.kind === k.DefaultClause) {
      // A clause of `switch (todo.status)`: only for its case (a default: for none of the others).
      const statement = node.parent?.parent;
      // (`switch (node.__typename)` narrows: a type condition of the document, no guard.)
      const discriminant = statement?.kind === k.SwitchStatement ? skipOuter(mod, (statement as Ast.SwitchStatement).expression) : undefined;
      const narrows = discriminant?.kind === k.PropertyAccessExpression && (discriminant as Ast.PropertyAccessExpression).name.text === '__typename';
      if (discriminant && !narrows) add((statement as Ast.SwitchStatement).expression, node.kind === k.CaseClause, node, true);
      continue;
    }
    if (node.kind === k.IfStatement) {
      const statement = node as Ast.IfStatement;
      if (same(child, statement.thenStatement)) add(statement.expression, true, node);
      else if (same(child, statement.elseStatement)) add(statement.expression, false, node);
    } else if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      if (same(child, conditional.whenTrue)) add(conditional.condition, true, node);
      else if (same(child, conditional.whenFalse)) add(conditional.condition, false, node);
    } else if (node.kind === k.BinaryExpression && same(child, (node as Ast.BinaryExpression).right)) {
      const operator = (node as Ast.BinaryExpression).operatorToken.kind;
      if (operator === k.AmpersandAmpersandToken || operator === k.BarBarToken) add((node as Ast.BinaryExpression).left, operator === k.AmpersandAmpersandToken, node);
    } else if (node.kind === k.Block || node.kind === k.SourceFile) {
      // `if (!user) return null;` before the read guards it too.
      for (const statement of (node as Ast.Block).statements) {
        if (same(statement, child)) break;
        const conditional = statement as Ast.IfStatement;
        if (statement.kind === k.IfStatement && !conditional.elseStatement && exitsOf(mod, conditional.thenStatement)) add(conditional.expression, false, statement, false, true);
      }
    }
  }
  return { function: name, guards };
}

/**
 * Whether a function's fragment is for a signal of the data (`{ todo }: { todo: ReadonlySignal<Todo | undefined> }`,
 * which reads `todo.value`): its fixture is `signal(mock<Todo>(...))`.
 */
export function takesSignal(mod: ModuleAnalysis, fragment: FragmentIR): boolean {
  const fn = mod.fragmentFns.get(fragment);
  const slot = fn && entryOf(mod, fn)?.slots.find((candidate) => candidate.fragment === fragment.name);
  const parameter = slot && fn.parameters[slot.index];
  if (!parameter) return false;
  let type = typeAt(mod, parameter);
  for (const name of slot.path) {
    const property = mod.facts.propertySymbol(mod.checker.getNonNullableType(type), name);
    if (!property) return false;
    type = mod.checker.getTypeOfSymbol(property);
  }
  return isSignalType(mod, type);
}

export function fragmentFor(mod: ModuleAnalysis, fn: FnNode, slot: Slot): FragmentIR {
  let fragment = mod.fragments.get(slot.fragment);
  if (!fragment) {
    fragment = {
      kind: 'fragment',
      name: slot.fragment,
      on: slot.on,
      file: mod.file,
      set: createSelectionSet(slot.on),
      arguments: [],
      start: fn.getStart(mod.sourceFile),
      end: fn.end,
    };
    mod.fragments.set(slot.fragment, fragment);
    mod.fragmentFns.set(fragment, fn);
  }
  return fragment;
}

export function slotTarget(mod: ModuleAnalysis, param: ParamPath): readonly Target[] {
  const entry = entryOf(mod, param.fn);
  const slot = entry?.slots.find(
    (candidate) =>
      candidate.index === param.index &&
      candidate.path.length === param.path.length &&
      candidate.path.every((segment, index) => segment === param.path[index]),
  );
  if (!slot) return EMPTY.targets;
  const fragment = fragmentFor(mod, param.fn, slot);
  return [{ set: fragment.set, root: fragment }];
}

