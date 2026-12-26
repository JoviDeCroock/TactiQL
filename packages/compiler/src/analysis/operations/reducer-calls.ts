/**
 * Reducers over an operation's result, and arguments passed through.
 */
import { type GraphQLField } from 'graphql';
import type { Edit } from '../analysis-results.ts';
import type { ExecutorMeta, FnNode, Target, Value } from '../analysis-types.ts';
import { isOptionalArgument, outermost } from '../analyze-functions.ts';
import { EMPTY } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { type Argument, type OperationIR, type VariableDef } from '../../ir.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isFunctionLiteral, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { typeAt } from '../checker-access.ts';
import { functionFromExpression } from '../spreads/actions.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { addVariable } from '../hoisting/page-parameters.ts';
import { resolve, union } from '../resolution/traced-values.ts';
import { compatible, returnsOf } from '../resolution/lost-reads.ts';
import { operationFor } from './operation-starts.ts';
import { addSpread } from '../spreads/returned-items.ts';
import { artifactBindingOf } from '../module/compiled-calls.ts';

/**
 * A subscription's reducer: the argument after the field's arguments, unless it is
 * the options object. Its events and what it returns are read like any other data,
 * so the compiler has to see the function.
 */
export function findReducer(mod: ModuleAnalysis, call: Ast.CallExpression, executor: ExecutorMeta): void {
  const k = mod.kind;
  const arg = call.arguments[executor.field.args.length ? 1 : 0];
  if (!arg || arg.kind === k.SpreadElement) return;
  const node = skipOuter(mod, arg);
  if (node.kind === k.ObjectLiteralExpression) return;
  if (!isFunctionLiteral(mod, node)) {
    const { SignatureKind } = mod.host.backend.sync;
    const type = mod.checker.getNonNullableType(typeAt(mod, node));
    if (!mod.checker.getSignaturesOfType(type, SignatureKind.Call).length) return; // options
  }
  executor.reducer = arg;
  executor.reducerFn = functionFromExpression(mod, node);
  if (executor.reducerFn || (!executor.target && !carriedAt(mod, call).length)) return;
  reportAt(mod, 'error', codes.reducerNotTraceable, arg,
    `Cannot see which function "${textOf(mod, arg)}" is, so the fields its events and its result are read with are unknown. ` +
    'Pass the reducer as a function literal, or as the name of a function declared in your code.');
}

/** An object literal the compiler can see each argument of. */
export function isArgumentsLiteral(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  return (
    node.kind === k.ObjectLiteralExpression &&
    (node as Ast.ObjectLiteralExpression).properties.every(
      (property) => property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment,
    )
  );
}

/**
 * Arguments passed as one object the compiler cannot see into (`mutation.addTodo(input)`,
 * as forms produce): every argument of the field becomes a variable of the same
 * name, read off the object once when the call runs (see `executorEdits`).
 */
export function passthroughArguments(mod: ModuleAnalysis, 
  field: GraphQLField<unknown, unknown>,
  operation: OperationIR,
  executor: ExecutorMeta,
  value: Ast.Node,
): Argument[] {
  executor.passthrough = new Map();
  const args: Argument[] = [];
  for (const arg of field.args) {
    const name = addVariable(mod, operation, arg.name, String(arg.type), `(${textOf(mod, value)}).${arg.name}`, value);
    executor.passthrough.set(operation.variables.find((variable) => variable.name === name)!, arg.name);
    args.push({ name: arg.name, value: { kind: 'variable', name } });
  }
  return args.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/**
 * What an executor call evaluates to: the root field's result, or for a subscription
 * with a reducer, whatever the reducer returns (the event, the previous value, or
 * other data entirely). Only where the call's type carries schema data.
 */
export function executorResult(mod: ModuleAnalysis, call: Ast.CallExpression, operation: OperationIR): Value {
  const { target, reducerFn } = mod.operationMeta.get(operation)!.executor!;
  const typenames = carriedAt(mod, call);
  if (!typenames.length) return EMPTY;
  let targets: readonly Target[];
  if (reducerFn && reducerFn.getSourceFile().fileName === mod.file) {
    targets = union(mod, returnsOf(mod, reducerFn)).targets;
  } else {
    // No reducer, or one declared in another module, which can only return the
    // events (and previous values) it is given.
    targets = target ? [{ set: target, root: operation }] : [];
  }
  targets = compatible(mod, targets, typenames);
  return targets.length ? { targets } : EMPTY;
}

/** The subscription a reducer literal is passed to: `subscription.field(args, (previous, event) => ...)`. */
export function reducerOf(mod: ModuleAnalysis, fn: FnNode): OperationIR | undefined {
  if (!isFunctionLiteral(mod, fn)) return undefined;
  const k = mod.kind;
  let node: Ast.Node = fn;
  while (
    node.parent &&
    (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.AsExpression ||
      node.parent.kind === k.SatisfiesExpression || node.parent.kind === k.NonNullExpression ||
      node.parent.kind === k.TypeAssertionExpression)
  ) {
    node = node.parent;
  }
  const parent = node.parent;
  if (!parent || parent.kind !== k.CallExpression) return undefined;
  const operation = operationFor(mod, parent as Ast.CallExpression);
  if (operation?.operation !== 'subscription') return undefined;
  return same(mod.operationMeta.get(operation)!.executor!.reducer, node) ? operation : undefined;
}

/**
 * A reducer passed by reference (`subscription.todoAdded(args, appendTodo)`) is called
 * with events, so its fragments are spread on the subscription's result.
 */
export function spreadReducer(mod: ModuleAnalysis, operation: OperationIR): void {
  const { call, executor } = mod.operationMeta.get(operation)!;
  const fn = executor?.reducerFn;
  if (!fn || reducerOf(mod, fn)) return;
  const entry = mod.host.entryFor(fn);
  if (!entry) return;
  const events = executor.target ? [{ set: executor.target, root: operation }] : [];
  for (const slot of entry.slots) {
    if (slot.index > 1 || slot.path.length) continue;
    // The previous value is what the reducer returned before: what the call evaluates
    // to, which can include the reducer's own fragments (not spread into themselves).
    const targets = slot.index === 1 ? events : resolve(mod, call).targets.filter((target) => target.root.name !== slot.fragment);
    addSpread(mod, targets, slot, entry, executor.reducer!, undefined);
  }
}

/** Applies the rewrites that fall inside a range to the source text of that range. */
export function textWithEdits(mod: ModuleAnalysis, start: number, end: number, edits: readonly Edit[]): string {
  let text = mod.sourceFile.text.slice(start, end);
  const inside = outermost(edits.filter((edit) => edit.start >= start && edit.end <= end)).sort((a, b) => b.start - a.start);
  for (const edit of inside) text = text.slice(0, edit.start - start) + edit.text + text.slice(edit.end - start);
  return text;
}

/**
 * Rewrites `executor.field(args, ...rest)` into `executor(artifact, "field", variables, ...rest)`.
 * Argument values keep their place, so they run once, in source order, when the call does.
 */
export function executorEdits(mod: ModuleAnalysis, operation: OperationIR, inner: readonly Edit[], linked: readonly VariableDef[]): Edit[] {
  const { call, executor } = mod.operationMeta.get(operation)!;
  const { args, passthrough, receiver, field } = executor!;
  const source = (node: Ast.Node) => textWithEdits(mod, node.getStart(mod.sourceFile), node.end, inner);

  const entries: string[] = [];
  // The linked variables: the call's own, minus any linking found unused, plus those
  // the fragments spread on the result need. The latter are evaluated here too.
  for (const variable of linked) {
    if (passthrough?.has(variable)) continue;
    const node = mod.inPlace.get(variable);
    entries.push(`${variable.name}: ${node ? source(node) : variable.expr}`);
  }
  let variables: string | undefined = entries.length ? `{ ${entries.join(', ')} }` : undefined;
  if (passthrough && args) {
    // Exactly the field's arguments, each read once: no extra keys reach the server,
    // and getters do not run again when urql hashes and serializes the variables.
    const chain = field.args.every(isOptionalArgument) ? '?.' : '.';
    const picks = [...passthrough].map(([variable, arg]) => `${variable.name}: $tactiql${chain}${arg}`);
    const picked = `(($tactiql) => ({ ${picks.join(', ')} }))(${source(args)})`;
    variables = entries.length ? `{ ...${picked}, ${entries.join(', ')} }` : picked;
  }

  const start = call.getStart(mod.sourceFile);
  // `executor?.field(...)` keeps its chain: when the executor is absent, nothing runs.
  const callee = call.expression.kind === mod.kind.NonNullExpression ? (call.expression as Ast.NonNullExpression).expression : call.expression;
  const optional = !!(callee as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).questionDotToken;
  const head = `${source(receiver)}${optional ? '?.' : ''}(${artifactBindingOf(mod, operation)}, ${JSON.stringify(field.name)}`;
  const first = call.arguments[0];
  if (!first) return [{ start, end: call.end, text: `${head}${variables ? `, ${variables}` : ''})` }];
  const firstStart = first.getStart(mod.sourceFile);
  if (!args) return [{ start, end: firstStart, text: `${head}, ${variables ?? 'undefined'}, ` }];
  return [
    { start, end: firstStart, text: `${head}, ` },
    { start: firstStart, end: first.end, text: variables ?? 'undefined' },
  ];
}

