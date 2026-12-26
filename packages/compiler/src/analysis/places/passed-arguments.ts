/**
 * Arguments a caller passes that a fragment's fields use (`classifyPassed`): constant, a variable, or unknown.
 */
import type { Edit, Entry } from '../analysis-results.ts';
import type { CallLike, PropertyEntry } from '../analysis-types.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { passedValueKey, type ArgSlot, type FragmentIR, type PassedValue, type PassedValues, type RootIR } from '../../ir.ts';
import { keyOf } from '../../shared/node-keys.ts';
import { throwsOtherwise } from '../hoisting/pure-calls.ts';
import { referenceText, slotOf } from '../fragment-arguments.ts';
import { textWithEdits } from '../operations/reducer-calls.ts';
import { hoistText, isArrayCallback, pageParamEdits } from '../hoisting/page-parameters.ts';
import { isCallLike, isFunctionBoundary, literalKey, skipOuter, textOf } from '../syntax-helpers.ts';
import { prefetchTypes, symbolAt, typeAt } from '../checker-access.ts';
import { computedOver, defaultsOf, literalOf, slotLabel } from './defaults.ts';
import { reassignedBinding } from '../bindings/assignments.ts';
import { writtenAfter } from '../writes/stale-writes.ts';
import { hoistContext, isTimely, lateFrom, moveAfterFix, unknownPassed } from './fragment-guards.ts';
import { canHoist } from '../hoisting/hoisted-arguments.ts';
import { throwingCallIn } from '../hoisting/quiet-code.ts';
import { ambientOf } from '../ambient-values.ts';
import { isIntrinsicTag } from '../positions/untyped-calls.ts';
import { ambientSource, ambientWritten, unknownPart, variableHint } from '../argument-sites.ts';
import { nameOfProperty } from '../module-syntax.ts';

/**
 * Source text of a value hoisted to where the query starts that does not throw
 * there, though the code passing it may only run behind a guard (`p && <C s={p.s} />`):
 * member accesses on a base that may be nullish by its declared type become
 * optional. Wherever the original does not throw, both evaluate the same. Undefined
 * when the expression can throw in another way (see `throwsOtherwise`), unless
 * `otherwise` says the caller keeps it from running where it would. A guard's text runs there
 * before the narrowing the source relies on (an early exit, a `switch`, a type guard): where the
 * source would not get that far, the read it guards does not happen either.
 */
export function totalText(mod: ModuleAnalysis, expression: Ast.Node, tested: ReadonlySet<string> = new Set(), otherwise = false): string | undefined {
  if (!otherwise && throwsOtherwise(mod, expression)) return undefined;
  const edits = nullishReads(mod, expression, tested);
  return edits && textWithEdits(mod, expression.getStart(mod.sourceFile), expression.end, [...edits, ...pageParamEdits(mod, expression)]);
}

/**
 * The reads in an expression of something that may be null or undefined by its declared type, and that no test in the
 * expression rules out (`a && a.b`, `a ? a.b : 5`): each as the edit that makes it optional. Undefined where one has no such
 * edit.
 */
export function nullishReads(mod: ModuleAnalysis, expression: Ast.Node, tested: ReadonlySet<string> = new Set()): Edit[] | undefined {
  const k = mod.kind;
  const edits: Edit[] = [];
  const known = new Set(tested);
  let throws = false;
  /** Visits what only runs once a test held, or did not. */
  const visitAfter = (node: Ast.Node, test: Ast.Node, held: boolean) => {
    const added = [...presentReferences(mod, test, held)].filter((ref) => !known.has(ref));
    for (const ref of added) known.add(ref);
    visit(node);
    for (const ref of added) known.delete(ref);
  };
  const visit = (node: Ast.Node) => {
    if (node.kind === k.BinaryExpression) {
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      visit(binary.left);
      if (operator === k.AmpersandAmpersandToken || operator === k.BarBarToken) visitAfter(binary.right, binary.left, operator === k.AmpersandAmpersandToken);
      else visit(binary.right);
      return;
    }
    if (node.kind === k.ConditionalExpression) {
      const { condition, whenTrue, whenFalse } = node as Ast.ConditionalExpression;
      visit(condition);
      visitAfter(whenTrue, condition, true);
      visitAfter(whenFalse, condition, false);
      return;
    }
    node.forEachChild(visit);
    if (node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return;
    const access = node as Ast.PropertyAccessExpression;
    const base = access.expression;
    const shortened = edits.some((edit) => edit.start >= base.pos && edit.end <= base.end);
    if (!shortened && (!mayBeNullish(mod, base) || known.has(referenceText(mod, base)))) return;
    const at = tokenAfter(mod, base.end, node.kind === k.PropertyAccessExpression ? '.' : '[');
    if (at === undefined) {
      throws = true;
      return;
    }
    if (access.questionDotToken) return;
    edits.push(node.kind === k.PropertyAccessExpression ? { start: at, end: at, text: '?' } : { start: at, end: at, text: '?.' });
  };
  visit(expression);
  return throws ? undefined : edits;
}

/**
 * References a test proves to be neither null nor undefined where it held (`a`, `a.b != null`, `a && b`) or did not (`!a`,
 * `a == null || b == null`). Against one of the two with `===`, where the declared type admits no other.
 */
function presentReferences(mod: ModuleAnalysis, test: Ast.Node, held: boolean, out = new Set<string>()): Set<string> {
  const k = mod.kind;
  const node = skipOuter(mod, test);
  /** Each object read on the way is there too: `a` of `a?.b`. */
  const present = (reference: Ast.Node) => {
    let at = skipOuter(mod, reference);
    while (at.kind === k.PropertyAccessExpression) {
      out.add(referenceText(mod, at));
      at = skipOuter(mod, (at as Ast.PropertyAccessExpression).expression);
    }
    if (at.kind === k.Identifier) out.add(referenceText(mod, at));
  };
  if (node.kind === k.PrefixUnaryExpression && (node as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
    return presentReferences(mod, (node as Ast.PrefixUnaryExpression).operand, !held, out);
  }
  if (node.kind !== k.BinaryExpression) {
    if (held) present(node);
    return out;
  }
  const { left, right, operatorToken } = node as Ast.BinaryExpression;
  const operator = operatorToken.kind;
  if (operator === (held ? k.AmpersandAmpersandToken : k.BarBarToken)) {
    presentReferences(mod, left, held, out);
    return presentReferences(mod, right, held, out);
  }
  const loose = operator === (held ? k.ExclamationEqualsToken : k.EqualsEqualsToken);
  if (!loose && operator !== (held ? k.ExclamationEqualsEqualsToken : k.EqualsEqualsEqualsToken)) return out;
  for (const [value, other] of [[left, right], [right, left]] as const) {
    const against = nullishLiteral(mod, other);
    if (!against) continue;
    const type = loose ? undefined : declaredType(mod, value);
    if (loose || (type && nullishPart(mod, type) === against)) present(value);
  }
  return out;
}

/** `null` or `undefined` as it is written. */
function nullishLiteral(mod: ModuleAnalysis, expression: Ast.Node): 'null' | 'undefined' | undefined {
  const node = skipOuter(mod, expression);
  if (node.kind === mod.kind.NullKeyword) return 'null';
  return node.kind === mod.kind.Identifier && (node as Ast.Identifier).text === 'undefined' ? 'undefined' : undefined;
}

/** References an expression being truthy proves present: `a` and `a.b` in `a && a.b`. */
export function testedReferences(mod: ModuleAnalysis, expression: Ast.Node): Set<string> {
  const k = mod.kind;
  const out = new Set<string>();
  const visit = (node: Ast.Node) => {
    node = skipOuter(mod, node);
    if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.AmpersandAmpersandToken) {
      visit((node as Ast.BinaryExpression).left);
      visit((node as Ast.BinaryExpression).right);
    } else if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
      out.add(referenceText(mod, node));
    }
  };
  visit(expression);
  return out;
}

/** Position of `char` after `from`, past whitespace and comments only. */
function tokenAfter(mod: ModuleAnalysis, from: number, char: string): number | undefined {
  const text = mod.sourceFile.text;
  let at = from;
  while (at < text.length) {
    if (/\s/.test(text[at]!)) at++;
    else if (text.startsWith('//', at)) at = text.indexOf('\n', at) < 0 ? text.length : text.indexOf('\n', at);
    else if (text.startsWith('/*', at)) at = text.indexOf('*/', at) < 0 ? text.length : text.indexOf('*/', at) + 2;
    else if (text.startsWith('?.', at)) return at + 1;
    else return text[at] === char ? at : undefined;
  }
  return undefined;
}

/** "null", "undefined" or "null or undefined": what a type allows of them, or undefined for neither. */
export function nullishPart(mod: ModuleAnalysis, type: Sync.Type): string | undefined {
  const { TypeFlags } = mod.host.backend.sync;
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  const isNull = members.some((member) => !!(member.flags & TypeFlags.Null));
  const isUndefined = members.some((member) => !!(member.flags & (TypeFlags.Undefined | TypeFlags.Void)));
  return isNull && isUndefined ? 'null or undefined' : isNull ? 'null' : isUndefined ? 'undefined' : undefined;
}

/** Whether an expression may be null or undefined by the types it is declared with. */
export function mayBeNullish(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const k = mod.kind;
  // Each side as it is declared: `big ? paging : SMALL` is nullish where `paging` is.
  const node = skipOuter(mod, expression);
  if (node.kind === k.ConditionalExpression) {
    const conditional = node as Ast.ConditionalExpression;
    return mayBeNullish(mod, conditional.whenTrue) || mayBeNullish(mod, conditional.whenFalse);
  }
  if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.QuestionQuestionToken) {
    return mayBeNullish(mod, (node as Ast.BinaryExpression).right);
  }
  // `big && { offset: 1 }`: the left when it is falsy.
  if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.AmpersandAmpersandToken) {
    return mayBeNullish(mod, (node as Ast.BinaryExpression).left) || mayBeNullish(mod, (node as Ast.BinaryExpression).right);
  }
  const type = declaredType(mod, expression);
  if (!type) return true;
  const nullish = TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void | TypeFlags.Any | TypeFlags.Unknown;
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  return members.some((member) => !!(member.flags & (nullish | TypeFlags.TypeParameter)));
}

/** The type an expression has before narrowing: guards do not hold where the query starts. */
export function declaredType(mod: ModuleAnalysis, expression: Ast.Node): Sync.Type | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (node.kind === k.Identifier) {
    const symbol = symbolAt(mod, node);
    return symbol && mod.checker.getTypeOfSymbol(symbol);
  }
  if (node.kind === k.PropertyAccessExpression) {
    const access = node as Ast.PropertyAccessExpression;
    const base = declaredType(mod, access.expression);
    return base && mod.facts.propertyType(mod.checker.getNonNullableType(base), access.name.text);
  }
  if (node.kind === k.ElementAccessExpression) return undefined;
  return typeAt(mod, node);
}

/** Classifies what a caller passes for one slot, in the caller's own root. */
function classifyPassed(mod: ModuleAnalysis, 
  expression: Ast.Node,
  root: RootIR,
  timely: boolean,
  context?: { when: string | undefined; unsure: boolean; unmodeled: boolean; before?: Ast.Node[] },
): PassedValue | undefined {
  const node = skipOuter(mod, expression);
  const literal = literalOf(mod, node);
  if (literal) return literal.value === undefined ? undefined : { kind: 'literal', value: literal.value };
  if (root.kind === 'operation') {
    // Before `canHoist`, which rules out reassigned bindings too but says less.
    if (reassignedBinding(mod, node) || writtenAfter(mod, node, mod.operationMeta.get(root)!, 'argument')) return unknownPassed(mod, 'written', node);
    if (!canHoist(mod, node, root)) return { ...unknownPassed(mod, 'late', node), from: lateFrom(mod, node) };
    // A value that can throw other than on a missing object only runs where its guards hold.
    const otherwise = throwsOtherwise(mod, node);
    const total = totalText(mod, node, new Set(), true);
    if (total === undefined || (otherwise && (!context || context.unsure || context.unmodeled || throwingCallIn(mod, context.before ?? [])))) {
      return unknownPassed(mod, 'throws', node);
    }
    const expr = otherwise && context?.when ? `${context.when} ? ${/^[\w$.?]+$/.test(total) ? total : `(${total})`} : undefined` : total;
    const text = textOf(mod, node);
    const plain = hoistText(mod, node);
    const hint = /^[\w$.]+$/.test(text) ? text.split('.').pop() : undefined;
    let when = context?.when;
    // A value that may be missing where the query starts although no guard on the way
    // says so was narrowed by something else (an early exit): it is only used where
    // it is there.
    if (when === undefined && !context?.unsure && (expr !== plain || mayBeNullish(mod, node))) {
      when = `${/^[\w$.?]+$/.test(expr) ? expr : `(${expr})`} != null`;
    }
    return { kind: 'hoist', expr, hint, timely, when, unsure: context?.unsure ?? false };
  }
  const fn = mod.fragmentFns.get(root);
  const param = fn && slotOf(mod, node, fn);
  if (!param) {
    // A value every query can compute for itself, as when the child reads it (but a context, which a definition cannot read):
    // in a reader of a live query, a signal's value, which the live query computes where it runs, as for a field it reads directly.
    const definition = mod.definitionConsumers.has(root) ? mod.consumers.get(root) : undefined;
    const ambient = ambientOf(mod, node);
    if (ambient && !('fail' in ambient) && !(definition !== undefined && ambient.contexts.length)) {
      // A write before it here is reported at the write; the value still binds the argument.
      ambientWritten(mod, node, root as FragmentIR);
      return { kind: 'ambient', value: ambientSource(mod, root as FragmentIR, ambient, node, variableHint(mod, node, [])) };
    }
    // Anything else read in a live query's reader: only what the live query can compute where it runs is known.
    const live = mod.liveReaders.get(root as FragmentIR);
    if (live) return { ...unknownPassed(mod, 'local', node), live } as PassedValue;
    // An object literal written here (`options={{ size: CFG.size }}`): each member, followed into the child's destructuring.
    const object = passedObject(mod, node, root, timely, context);
    if (object) return object;
    // Read from what a definition returns: its query starts with the definition's argument and nothing else.
    if (definition !== undefined) return { ...unknownPassed(mod, 'definition', node), definition };
    // Computed from this function's own props (`n={count + 1}`): computed again by whoever spreads it.
    const over = fn ? computedOver(mod, fn, node) : undefined;
    if (over && 'computed' in over) return { kind: 'computed', computed: over.computed, timely };
    const part = unknownPart(mod, node, fn);
    const startsIn = mod.callConsumers.has(root as FragmentIR) ? mod.consumers.get(root as FragmentIR) : undefined;
    return { ...unknownPassed(mod, 'local', node), ...(part ? { part } : {}), ...(startsIn ? { startsIn } : {}) };
  }
  const slot: ArgSlot = { index: param.index, path: param.path };
  return { kind: 'slot', slot, label: slotLabel(mod, param), defaults: defaultsOf(mod, node, param), timely };
}

/**
 * An object literal passed in a fragment root, as its members (see `PassedValue`), when
 * each has a plain name and none is a spread, a method or an accessor.
 */
function passedObject(mod: ModuleAnalysis, 
  node: Ast.Node,
  root: RootIR,
  timely: boolean,
  context: Parameters<typeof classifyPassed>[4],
): PassedValue | undefined {
  const k = mod.kind;
  if (node.kind !== k.ObjectLiteralExpression) return undefined;
  const members: [string, PassedValue][] = [];
  for (const property of (node as Ast.ObjectLiteralExpression).properties) {
    if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return undefined;
    const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
    if (name === undefined) return undefined;
    const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name;
    const passed = classifyPassed(mod, value, root, timely, context);
    const at = members.findIndex(([other]) => other === name);
    if (at >= 0) members.splice(at, 1);
    // `undefined`: as if the member were left out.
    if (passed) members.push([name, passed]);
  }
  return { kind: 'object', members, text: textOf(mod, node), start: node.getStart(mod.sourceFile), end: node.end };
}

/**
 * What a call passes for each parameter slot of the callee that is not schema data,
 * classified in the root the spread lands in. Linking matches these against the
 * arguments the callee's fragments turn out to have.
 */
export function passedValues(mod: ModuleAnalysis, node: CallLike, entry: Entry, root: RootIR): PassedValues {
  const cacheKey = `${keyOf(node)}@${root.kind}:${root.name}`;
  const cached = mod.passedCache.get(cacheKey);
  if (cached) return cached;
  const k = mod.kind;
  const values = new Map<string, PassedValue>();
  const literal = new Set<number>();
  const open = new Set<number>();
  let restFrom: number | undefined;
  const timely = isTimely(mod, node, root);
  const context = root.kind === 'operation' ? hoistContext(mod, node, root) : undefined;
  const isSchemaSlot = (index: number, name?: string) =>
    entry.slots.some((slot) =>
      slot.index === index && (name === undefined ? !slot.path.length : slot.path.length === 1 && slot.path[0] === name));

  // Properties of an object: JSX attributes or an object literal argument, in order,
  // the later winning as in JavaScript. A spread, or a computed key the compiler
  // cannot name, may override any property before it and supply any not listed.
  const properties = (index: number, list: readonly Ast.Node[], read: (property: Ast.Node) => PropertyEntry | undefined) => {
    literal.add(index);
    const entries = list.map(read);
    prefetchTypes(mod, entries.flatMap((entry) => (entry?.kind === 'property' && entry.value ? [skipOuter(mod, entry.value)] : [])));
    // Names listed so far, and where: a later override is reported at the property.
    const listed = new Map<string, Ast.Node>();
    entries.forEach((entry, position) => {
      if (!entry) return;
      const node = list[position]!;
      if (entry.kind === 'spread') {
        open.add(index);
        const reason = node.kind === k.SpreadAssignment || node.kind === k.JsxSpreadAttribute ? 'spread' : 'computed';
        for (const [name, at] of listed) {
          // Points at the property overridden; a computed key's message quotes the key.
          const unknown = unknownPassed(mod, reason, at) as Extract<PassedValue, { kind: 'unknown' }>;
          values.set(passedValueKey(index, name), reason === 'computed' ? { ...unknown, text: textOf(mod, node) } : { ...unknown, fix: moveAfterFix(mod, name, at, node, list) });
        }
        return;
      }
      const names = entry.kind === 'property' ? [entry.name] : entry.names;
      for (const name of names) {
        if (isSchemaSlot(index, name)) continue;
        listed.set(name, node);
        const key = passedValueKey(index, name);
        if (entry.kind === 'computed') values.set(key, unknownPassed(mod, 'computed', node));
        else if (!entry.value) values.set(key, { kind: 'literal', value: true });
        else {
          const value = classifyPassed(mod, entry.value, root, timely, context);
          if (value) values.set(key, value);
          else values.delete(key);
        }
      }
    });
  };

  if (!isCallLike(mod, node)) {
    properties(0, node.attributes.properties, (attribute) => {
      if (attribute.kind === k.JsxSpreadAttribute) return { kind: 'spread' };
      if (attribute.kind !== k.JsxAttribute) return undefined;
      const { name, initializer } = attribute as Ast.JsxAttribute;
      if (name.kind !== k.Identifier || (name as Ast.Identifier).text === 'key') return undefined;
      const text = (name as Ast.Identifier).text;
      if (initializer && initializer.kind === k.JsxExpression) {
        const expression = (initializer as Ast.JsxExpression).expression;
        return expression ? { kind: 'property', name: text, value: expression } : undefined;
      }
      // A bare attribute is `true`; `attr="text"` is a string literal.
      return { kind: 'property', name: text, value: initializer };
    });
    // Children are a prop too, but not one the compiler can see as a value.
    const element = node.parent as Ast.JsxElement;
    if (node.kind === k.JsxOpeningElement && element.children.length && !isSchemaSlot(0, 'children')) {
      values.set(passedValueKey(0, 'children'), unknownPassed(mod, 'local', element));
    }
  } else {
    const args = node.arguments ?? [];
    prefetchTypes(mod, args.map((arg) => skipOuter(mod, arg)));
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]!;
      if (arg.kind === k.SpreadElement) {
        restFrom = index;
        break;
      }
      if (isSchemaSlot(index)) continue;
      const value = classifyPassed(mod, arg, root, timely, context);
      if (value) values.set(passedValueKey(index), value);
      const object = skipOuter(mod, arg);
      if (object.kind !== k.ObjectLiteralExpression) continue;
      properties(index, (object as Ast.ObjectLiteralExpression).properties, (property) => {
        if (property.kind === k.SpreadAssignment) return { kind: 'spread' };
        const key = (property as Ast.PropertyAssignment).name;
        let name = nameOfProperty(mod, key);
        if (name === undefined && key && key.kind === k.ComputedPropertyName) {
          const names = computedNames(mod, (key as Ast.ComputedPropertyName).expression);
          if (!names) return { kind: 'spread' };
          if (names.length !== 1) return { kind: 'computed', names };
          name = names[0]!;
        }
        if (name === undefined) return { kind: 'spread' };
        if (property.kind === k.PropertyAssignment) return { kind: 'property', name, value: (property as Ast.PropertyAssignment).initializer };
        if (property.kind === k.ShorthandPropertyAssignment) {
          return { kind: 'property', name, value: (property as Ast.ShorthandPropertyAssignment).name };
        }
        return { kind: 'property', name, value: property }; // a method or accessor: never a literal, so unknown
      });
    }
  }

  const leaves = !isCallLike(mod, node) && !staysAsWritten(mod, node);
  const clones = leaves ? mod.host.clonedProps() : undefined;
  for (const name of clones?.names ?? []) {
    if (!isSchemaSlot(0, name)) values.set(passedValueKey(0, name), { ...unknownPassed(mod, 'cloned', node), text: cloneText(mod, clones!.at.get(name)!) });
  }
  if (clones?.any) for (const [key, value] of values) if (value.kind !== 'unknown') values.set(key, { ...unknownPassed(mod, 'cloned', node), text: cloneText(mod, clones.any) });
  const passed: PassedValues = { values, literal, open, restFrom, ...(leaves ? { leaves: leavingFrom(mod, node as Ast.JsxOpeningElement) } : {}), ...(clones?.any ? { cloned: { text: cloneText(mod, clones.any) } } : {}) };
  mod.passedCache.set(cacheKey, passed);
  return passed;
}

function leavingFrom(mod: ModuleAnalysis, node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): number {
  const start = node.getStart(mod.sourceFile);
  mod.leaving.set(start, node.kind === mod.kind.JsxOpeningElement ? node.parent : node);
  return start;
}

function cloneText(mod: ModuleAnalysis, call: Ast.Node): string {
  return `cloneElement() at ${mod.host.position(call)}`;
}

/**
 * Whether an element is rendered with the props written on it: it is a child of a DOM element or a fragment, or what a
 * component returns, so only React holds it. Any other may reach a `cloneElement()`: passed to one, handed to a component
 * as a prop or a child (`<Tabs><Tab todo={todo} /></Tabs>`), kept in a variable, returned by a helper.
 */
function staysAsWritten(mod: ModuleAnalysis, node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): boolean {
  const k = mod.kind;
  let at: Ast.Node = node.kind === k.JsxOpeningElement ? node.parent : node;
  for (;;) {
    const parent: Ast.Node | undefined = at.parent;
    if (!parent) return false;
    switch (parent.kind) {
      case k.ParenthesizedExpression:
      case k.AsExpression:
      case k.SatisfiesExpression:
      case k.NonNullExpression:
      case k.ConditionalExpression:
      case k.JsxExpression:
      case k.ArrayLiteralExpression:
        at = parent;
        continue;
      case k.BinaryExpression: {
        const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
        if (operator !== k.AmpersandAmpersandToken && operator !== k.BarBarToken && operator !== k.QuestionQuestionToken) return false;
        at = parent;
        continue;
      }
      case k.JsxFragment:
        return true;
      case k.JsxElement:
        return isIntrinsicTag(mod, (parent as Ast.JsxElement).openingElement.tagName);
      case k.ReturnStatement:
      case k.ArrowFunction: {
        let fn: Ast.Node | undefined = parent;
        while (fn && !isFunctionBoundary(mod, fn)) fn = fn.parent;
        if (!fn) return false;
        if (isArrayCallback(mod, fn)) {
          at = fn.parent;
          continue;
        }
        const name = (fn as Ast.FunctionDeclaration).name ?? (fn.parent.kind === k.VariableDeclaration ? (fn.parent as Ast.VariableDeclaration).name : undefined);
        return !!name && /^[A-Z]/.test(textOf(mod, name));
      }
      default:
        return false;
    }
  }
}

/** Whether a computed key may be `name`: its type allows it (a literal, a union of them), or any name. */
export function mayBeKey(mod: ModuleAnalysis, key: Ast.Node, name: string): boolean {
  const literal = literalKey(mod, key);
  if (literal !== undefined) return literal === name;
  return computedNames(mod, key)?.includes(name) ?? true;
}

/**
 * The property names a computed key can evaluate to, from its type: one for a
 * literal (`['n']`), several for a union of literals; undefined when it can be any.
 */
export function computedNames(mod: ModuleAnalysis, expression: Ast.Node): string[] | undefined {
  const { TypeFlags } = mod.host.backend.sync;
  const type = typeAt(mod, skipOuter(mod, expression));
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  const names: string[] = [];
  for (const member of members) {
    if (member.flags & TypeFlags.StringLiteral) names.push((member as Sync.StringLiteralType).value);
    else if (member.flags & TypeFlags.NumberLiteral) names.push(String((member as Sync.NumberLiteralType).value));
    else return undefined;
  }
  return names.length ? names : undefined;
}

