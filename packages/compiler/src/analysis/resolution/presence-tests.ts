/** Tests of whether an object has a field: `'author' in hit`, `Object.hasOwn(hit, 'author')`. */
import type { Ast } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { literalKey, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { isGlobalObject } from '../spreads/held-values.ts';
import { prefetchTypes, typeAt } from '../checker-access.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { computedNames } from '../places/passed-arguments.ts';
import { keysPassed } from './read-keys.ts';
import { shortText } from '../provenance.ts';
import { resolve } from './traced-values.ts';
import { untraceable } from './untraced-reasons.ts';
import { unionMembers } from '../packages/row-types.ts';
import { selectField } from '../selections.ts';

/** A test of whether `object` has the property `key` evaluates to; `keyFirst` where the key is written before the object. */
interface PresenceTest {
  readonly key: Ast.Node;
  readonly object: Ast.Node;
  readonly keyFirst: boolean;
}

/** `key in object`, `object.hasOwnProperty(key)`, `Object.hasOwn(object, key)`, `Reflect.has(object, key)`, `Object.prototype.hasOwnProperty.call(object, key)`. */
function presenceTest(mod: ModuleAnalysis, node: Ast.Node): PresenceTest | undefined {
  const k = mod.kind;
  if (node.kind === k.BinaryExpression) {
    const { left, right, operatorToken } = node as Ast.BinaryExpression;
    return operatorToken.kind === k.InKeyword && left.kind !== k.PrivateIdentifier ? { key: left, object: right, keyFirst: true } : undefined;
  }
  if (node.kind !== k.CallExpression) return undefined;
  const call = node as Ast.CallExpression;
  const member = skipOuter(mod, call.expression);
  const [first, second] = call.arguments;
  if (member.kind !== k.PropertyAccessExpression || !first || call.arguments.some((argument) => argument.kind === k.SpreadElement)) return undefined;
  const { name, expression: receiver } = member as Ast.PropertyAccessExpression;
  if (name.text === 'hasOwnProperty') return second ? undefined : { key: first, object: receiver, keyFirst: false };
  if (!second) return undefined;
  const builtin = (name.text === 'hasOwn' && isGlobalObject(mod, receiver, 'Object')) || (name.text === 'has' && isGlobalObject(mod, receiver, 'Reflect')) ||
    (name.text === 'call' && /^(\{\}|Object\.prototype)\.hasOwnProperty$/.test(textOf(mod, skipOuter(mod, receiver)).replace(/[()\s]/g, '')));
  return builtin ? { key: second, object: first, keyFirst: false } : undefined;
}

/**
 * Compiles each test of a field on schema data (`'author' in hit ? hit.text : hit.name`). What is asked is whether the
 * object is of a type that has the field, which its `__typename` says: the response has the field only where a read selects
 * it, and under another key where it has arguments. So `__typename` is selected and the test asks for the types with the
 * field; an object the code made, which has no type, is asked itself. A key that may be any string is an error.
 */
export function checkPresence(mod: ModuleAnalysis, nodes: readonly Ast.Node[]): void {
  const tests = nodes.flatMap((node) => {
    const test = presenceTest(mod, node);
    return test ? [{ node, ...test }] : [];
  });
  prefetchTypes(mod, tests.map(({ object }) => object));
  for (const { node, key, object, keyFirst } of tests) {
    const type = withoutNullish(mod, typeAt(mod, object));
    const typenames = mod.facts.direct(type);
    if (!typenames.length) continue;
    const possible = [...new Set(typenames.flatMap((typename) => mod.schema.possibleTypes(typename)))];
    const literal = literalKey(mod, key);
    const names = literal !== undefined ? [literal] : computedNames(mod, key) ?? keysPassed(mod, key);
    if (!names) {
      reportAt(mod, 'error', codes.computedKey, node,
        `Cannot tell which field "${shortText(mod, node)}" looks for: the key "${shortText(mod, key)}" is not a string literal or a union of them, ` +
          'and the object holds only the fields the code reads by name. Write the field\'s name, or test the type: ' +
          `${shortText(mod, object)}.__typename === '${possible[0]}'.`,
        { recipe: 'test-the-type' });
      continue;
    }
    const having = names.map((name) => [name, possible.filter((typename) => mod.schema.field(typename, name))] as const);
    if (having.every(([, types]) => !types.length)) continue;
    const { targets, why, param } = resolve(mod, object);
    if (!targets.length) {
      if (why && !param) untraceable(mod, object, why, node, names[0]);
      continue;
    }
    const always = having.every(([, types]) => types.length === possible.length) &&
      unionMembers(mod, [type]).every((member) => mod.facts.direct(member).length > 0);
    if (!always) selectField(mod, targets, typenames, '__typename', node);
    const types = having.length === 1 ? JSON.stringify(having[0]![1]) : `(${JSON.stringify(Object.fromEntries(having))}[key] ?? [])`;
    const test = always ? 'data != null' : `data != null && (key in data || ${types}.includes(data.__typename))`;
    const [one, other] = keyFirst || object.pos < key.pos ? [keyFirst ? key : object, keyFirst ? object : key] : [key, object];
    const start = node.getStart(mod.sourceFile);
    // (At the start of a statement, after a line with no semicolon, a parenthesis would call what that line ends with.)
    let whole = node;
    while (whole.parent && whole.kind !== mod.kind.ExpressionStatement && whole.parent.getStart(mod.sourceFile) === start) whole = whole.parent;
    const apart = whole.kind === mod.kind.ExpressionStatement ? '0, ' : '';
    mod.edits.push(
      { start, end: one.getStart(mod.sourceFile), text: `${apart}((${keyFirst ? 'key, data' : 'data, key'}) => ${test})(` },
      { start: one.end, end: other.getStart(mod.sourceFile), text: ', ' },
      { start: other.end, end: node.end, text: ')' },
    );
    mod.followedTests.add(keyOf(node));
  }
}

/** Whether a call only tests for a field, which `checkPresence` compiled: what it is handed is read no further. */
export function testsPresence(mod: ModuleAnalysis, node: Ast.Node): boolean {
  return mod.followedTests.has(keyOf(node));
}

