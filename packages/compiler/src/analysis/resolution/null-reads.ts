/**
 * Reads the checker takes for impossible: a variable it sees as `null` or `never` at the place, though another
 * function sets it.
 */
import { type FnNode, type Value } from '../analysis-types.ts';
import { EMPTY, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isFnNode, isFunctionLiteral, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, signatureOf, typeAt } from '../checker-access.ts';
import { isConstName } from '../bindings/assignments.ts';
import { primitiveType } from '../module/captures.ts';
import { isListValue, memberOf } from './member-types.ts';
import { mayCarry } from './object-members.ts';
import { shortText } from '../provenance.ts';
import { isArrayCallback } from '../hoisting/page-parameters.ts';
import { resolve } from './traced-values.ts';
import { implementationOf } from '../fragment-arguments.ts';
import { returnsOf } from './lost-reads.ts';
import { nameOfProperty } from '../module-syntax.ts';

/**
 * Whether a value read here is a variable of schema data the checker takes for null: `let last: Todo | null = null;
 * todos.forEach((todo) => { last = todo; }); last?.text`.
 */
export function takenForNull(mod: ModuleAnalysis, receiver: Ast.Node, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  if (!(type.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Never))) return false;
  const name = skipOuter(mod, receiver);
  const declaration = name.kind === mod.kind.Identifier ? declarationOf(mod, name) : undefined;
  if (declaration?.kind !== mod.kind.VariableDeclaration || isConstName(mod, (declaration as Ast.VariableDeclaration).name)) return false;
  const initial = (declaration as Ast.VariableDeclaration).initializer;
  return (!initial || primitiveType(mod, typeAt(mod, initial))) && mod.facts.carried(typeAt(mod, (declaration as Ast.VariableDeclaration).name)).length > 0;
}

/**
 * A read of a field on schema data typed as a schema type it cannot be. What the
 * value holds besides (an object literal's member, a deeper props object) reads as
 * usual; data of an unrelated type is an error, since the read would select nothing.
 */
export function impossibleRead(mod: ModuleAnalysis, base: Value, access: Ast.Node, receiver: Ast.Node, name: string, claimed: readonly string[] | undefined): Value {
  if (base.members?.has(name) || base.lazy?.has(name) || base.computed || base.param || base.open || !base.targets.length) {
    return memberOf(mod, base, name, access, receiver);
  }
  const actual = [...new Set(base.targets.flatMap((target) => mod.schema.possibleTypes(target.set.type)))].sort();
  if (actual.some((typename) => mod.schema.field(typename, name))) return memberOf(mod, base, name, access, receiver);
  const said = claimed?.filter((typename) => !actual.includes(typename));
  const typed = !said ? ', and its type was narrowed to never' : said.length ? `, but its type says it is ${said.join(' | ')}` : ', but its type gives it one';
  const own = said && !said.length ? plainOwnMember(mod, access, receiver, name) : undefined;
  if (own === 'written') return EMPTY;
  const cause = said ? impossibleCause(mod, receiver, 0, name) : 'a type predicate or a check';
  if (!cause && own) return EMPTY;
  if (!cause) {
    // Nothing in the code says it is of that type: the compiler followed it to the wrong data, which no one can fix by checking __typename.
    reportAt(mod, 'error', codes.untraceable, access,
      `Cannot tell where "${textOf(mod, receiver)}" comes from: the compiler followed it to schema data of type ${actual.join(' | ')}, which has no ` +
      `field "${name}"${typed}, and no cast, assertion or type predicate on the way says so. Pass the value on by itself where it is made ` +
      '(an object with a property for each value, { todo, author }, rather than a list or tuple a function makes of several), or read the field there.',
      { recipe: 'pass-by-itself' });
    return { targets: EMPTY.targets, why: REPORTED };
  }
  reportAt(mod, 'error', codes.impossibleType, access,
    `"${textOf(mod, receiver)}" is schema data of type ${actual.join(' | ')}, which has no field "${name}"${typed}: ${cause} gives it a type it ` +
    'cannot be, so the read would select nothing. ' +
    (actual.length > 1
      ? `Check ${textOf(mod, receiver)}.__typename to tell which of ${actual.join(' | ')} it is, and read the fields that type has.`
      : `Read "${name}" where the schema has it: on a field of ${actual[0]} that leads to the type that has it, or on data of that type.`),
    { recipe: actual.length > 1 ? 'check-typename' : 'read-where-schema-has-it' });
  return { targets: EMPTY.targets, why: REPORTED };
}

/**
 * Whether a name is a plain value the project gives an object beside the data it copies: `label` of what
 * `const vm = (todo: Todo) => ({ ...todo, label: todo.text })` returns, where another schema type has a field `label`.
 * `written`: the checker finds it in an object literal; `declared`: in a type of the project's own (`type VM = Todo & { label:
 * string }`), which a cast or a check could give data that has no such value. Undefined for what may hold data, and for a
 * property of the schema's own types.
 */
function plainOwnMember(mod: ModuleAnalysis, access: Ast.Node, receiver: Ast.Node, name: string): 'written' | 'declared' | undefined {
  const k = mod.kind;
  if (mayCarry(mod, access)) return undefined;
  const declarations = mod.facts.propertySymbol(mod.checker.getNonNullableType(typeAt(mod, receiver)), name)?.declarations ?? [];
  if (!declarations.length || declarations.some((each) => isExternalPath(each.path) || each.path === mod.host.generatedPath)) return undefined;
  if (declarations.every((each) => each.kind === k.PropertyAssignment || each.kind === k.ShorthandPropertyAssignment)) return 'written';
  return declarations.every((each) => each.kind === k.PropertyAssignment || each.kind === k.ShorthandPropertyAssignment || each.kind === k.PropertySignature) ? 'declared' : undefined;
}

/**
 * What gives a value a schema type its data cannot be, for TACTIQL1085: a cast or an
 * assertion on the way to it, a check that narrows it, or the declared return type
 * of the function it comes from. Undefined when nothing in the code does.
 */
function impossibleCause(mod: ModuleAnalysis, node: Ast.Node, depth: number, name: string): string | undefined {
  const k = mod.kind;
  if (depth > 6) return undefined;
  if ((node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression)) {
    const type = (node as Ast.AsExpression).type;
    const constant = type?.kind === k.TypeReference && textOf(mod, type) === 'const';
    if (!constant) return `the cast "${shortText(mod, node)}"`;
  }
  if (node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression || node.kind === k.SatisfiesExpression ||
      node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) {
    return impossibleCause(mod, (node as Ast.ParenthesizedExpression).expression, depth + 1, name);
  }
  if (node.kind === k.Identifier) {
    const declaration = declarationOf(mod, node);
    if (!declaration) return undefined;
    const declared = (declaration as Ast.VariableDeclaration).name;
    // Narrowed where it is read (`if (isUser(value))`, `asserts value is User`).
    if (declared && declared.kind === k.Identifier && typeAt(mod, node).id !== typeAt(mod, declared).id) return `a check that narrows "${textOf(mod, node)}"`;
    if (declaration.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer) {
      const annotated = (declaration as Ast.VariableDeclaration).type;
      return impossibleCause(mod, (declaration as Ast.VariableDeclaration).initializer!, depth + 1, name) ??
        (annotated ? `the type annotation of "${textOf(mod, declared)}" (${textOf(mod, annotated)})` : undefined);
    }
    if (declaration.kind === k.Parameter) {
      // A callback's item: what the list it is called on holds, filtered by a type predicate (`(x): x is User => ...`).
      const fn = declaration.parent as FnNode;
      const call = fn && isArrayCallback(mod, fn) ? calleeMember(mod, (fn.parent as Ast.CallExpression).expression) : undefined;
      return call?.receiver ? impossibleCause(mod, skipOuter(mod, call.receiver), depth + 1, name) : undefined;
    }
    return undefined;
  }
  // `props.todo` of `props: { todo: Todo & { name: string } }`: the type the parameter is declared with.
  if (node.kind === k.PropertyAccessExpression) {
    const inner = impossibleCause(mod, skipOuter(mod, (node as Ast.PropertyAccessExpression).expression), depth + 1, name);
    if (inner) return inner;
    let base = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
    while (base.kind === k.PropertyAccessExpression) base = skipOuter(mod, (base as Ast.PropertyAccessExpression).expression);
    const declaration = base.kind === k.Identifier ? declarationOf(mod, base) : undefined;
    const annotated = declaration && (declaration.kind === k.Parameter || declaration.kind === k.BindingElement) && resolve(mod, node).targets.length;
    return annotated ? `the declared type of "${textOf(mod, node)}" (${mod.checker.typeToString(typeAt(mod, node))})` : undefined;
  }
  if (node.kind === k.CallExpression) {
    const call = node as Ast.CallExpression;
    const member = calleeMember(mod, call.expression);
    // `list.filter((x): x is User => ...)`: the predicate; `list.find(...)`, `list.at(0)`: what the list is.
    if (member && isListValue(mod, member.receiver)) {
      const predicate = call.arguments.find((argument) => isFunctionLiteral(mod, skipOuter(mod, argument)) &&
        (skipOuter(mod, argument) as FnNode).type?.kind === k.TypePredicate);
      if (predicate) return `the type predicate "${shortText(mod, (skipOuter(mod, predicate) as FnNode).type!)}"`;
      return impossibleCause(mod, skipOuter(mod, member.receiver), depth + 1, name);
    }
    const signature = signatureOf(mod, call);
    const handle = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    const fn = handle && !isExternalPath(handle.path) ? handle.resolve() : undefined;
    if (!fn || !isFnNode(mod, fn)) return undefined;
    // The function says what it returns (an overload, an annotation), or a cast in what it returns.
    const body = fn.body ? fn : implementationOf(mod, fn);
    const returns = (body && returnsOf(mod, body)) ?? [];
    for (const returned of returns) {
      const inner = impossibleCause(mod, returned, depth + 1, name);
      if (inner) return `${inner} in "${textOf(mod, call.expression)}"`;
    }
    // (Objects that each write the name say no more than what they are.)
    const writes = (each: Ast.Node) => each.kind === k.ObjectLiteralExpression && (each as Ast.ObjectLiteralExpression).properties.some((property) =>
      property.kind !== k.SpreadAssignment && nameOfProperty(mod, (property as Ast.PropertyAssignment).name) === name);
    if (fn.type && !(returns.length && returns.every((each) => writes(skipOuter(mod, each))))) return `the declared return type of "${textOf(mod, call.expression)}" (${textOf(mod, fn.type)})`;
    return undefined;
  }
  return undefined;
}

