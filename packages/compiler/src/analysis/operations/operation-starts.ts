/**
 * The operation a start makes, one of its own for each call, and the promise members read off it.
 */
import type { ExecutorMeta } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { DEFINE_PAGES, DEFINE_QUERY, START_PAGES, START_QUERY } from '../../schema/codegen.ts';
import { createSelectionSet, type OperationIR } from '../../ir.ts';
import { keyOf } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { executorCall, generatedEntry } from './executor-calls.ts';
import { adhocOperation, definitionOperation, isAdhocCall, readStableUnder } from './definition-operations.ts';
import { typeAt } from '../checker-access.ts';
import { checkHookPlace } from './start-places.ts';
import { isKeyedSource, pagesOperation } from './pages-operations.ts';
import { executorOperation } from './mutation-calls.ts';
import { isFnNode, isFunctionBoundary, qualifiedName, skipOuter, textOf } from '../syntax-helpers.ts';
import { actionCall } from '../spreads/actions.ts';
import { functionName, nameOfProperty } from '../module-syntax.ts';
import { isGlobalObject } from '../spreads/held-values.ts';

export function operationFor(mod: ModuleAnalysis, call: Ast.CallExpression): OperationIR | undefined {
  const key = keyOf(call);
  return mod.operationsByCall.make(key, null, () => operationNow(mod, call)) ?? undefined;
}

function operationNow(mod: ModuleAnalysis, call: Ast.CallExpression): OperationIR | undefined {
  const entry = mod.schema.queryType ? generatedEntry(mod, call) : undefined;
  if (entry === DEFINE_QUERY || entry === DEFINE_PAGES) return definitionOperation(mod, call, entry);
  // `startQuery(definition, arg)` and `startPages(definition, arg)` run the definition's operation.
  if ((entry === START_QUERY || entry === START_PAGES) && call.arguments[0] && mod.facts.isDefinition(typeAt(mod, call.arguments[0]))) {
    checkHookPlace(mod, call, entry);
    return undefined;
  }
  // `startQuery(todo)`: the object a component was given, read again by its key in a request of its own.
  if (entry === START_QUERY && call.arguments[0] && call.arguments.length <= 2 && isKeyedSource(mod, call.arguments[0])) {
    checkHookPlace(mod, call, entry);
    const operation = createOperation(mod, call, 'query', 'Query', mod.schema.queryType!);
    const meta = mod.operationMeta.get(operation)!;
    meta.options = call.arguments[1];
    meta.keyed = { source: call.arguments[0] };
    return operation;
  }
  if (entry === START_QUERY && call.arguments.length <= 1 && call.arguments[0]?.kind !== mod.kind.SpreadElement) {
    const operation = createOperation(mod, call, 'query', 'Query', mod.schema.queryType!);
    mod.operationMeta.get(operation)!.options = call.arguments[0];
    readStableUnder(mod, operation, call.arguments[0], `${START_QUERY}()`);
    checkHookPlace(mod, call, entry);
    return operation;
  }
  if (entry === START_PAGES) {
    checkHookPlace(mod, call, entry);
    return pagesOperation(mod, call);
  }
  if (mod.schema.queryType && isAdhocCall(mod, call)) return adhocOperation(mod, call);
  const executor = executorCall(mod, call);
  return executor && executorOperation(mod, call, executor);
}

export function createOperation(mod: ModuleAnalysis, 
  call: Ast.CallExpression,
  type: OperationIR['operation'],
  suffix: string,
  rootType: string,
  executor?: ExecutorMeta,
  named?: string,
): OperationIR {
  let boundary: Ast.Node | undefined;
  let name: string | undefined = named;
  for (let node = call.parent; node; node = node.parent) {
    if (!isFunctionBoundary(mod, node)) continue;
    boundary ??= node;
    // An action goes by the function it is written in (not by the tuple `const action = useAction(fn)` declares).
    if (!name && isFnNode(mod, node) && !actionCall(mod, node)) name = functionName(mod, node);
    if (name && boundary) break;
  }

  const base = qualifiedName(mod, name) + suffix;
  let operationName = base;
  for (let index = 2; mod.operations.some((other) => other.name === operationName); index++) {
    operationName = `${base}${index}`;
  }

  const operation: OperationIR = {
    kind: 'operation',
    operation: type,
    name: operationName,
    file: mod.file,
    set: createSelectionSet(rootType),
    variables: [],
    start: call.getStart(mod.sourceFile),
    end: call.end,
    argsStart: call.expression.end,
  };
  mod.operations.push(operation);
  mod.operationsByCall.set(keyOf(call), operation);
  mod.operationMeta.set(operation, { call, callStart: operation.start, boundary, executor });
  return operation;
}

/** What a member read off a promise names: a name, a literal or constant key (QA13 #12); undefined for a symbol or a key the checker cannot name. */
export function promiseMemberName(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  if (node.kind === k.PropertyAccessExpression) {
    const name = (node as Ast.PropertyAccessExpression).name;
    return nameOfProperty(mod, name) ?? textOf(mod, name);
  }
  const argument = skipOuter(mod, (node as Ast.ElementAccessExpression).argumentExpression);
  if (argument.kind === k.StringLiteral || argument.kind === k.NoSubstitutionTemplateLiteral || argument.kind === k.NumericLiteral) {
    return (argument as Ast.StringLiteral).text;
  }
  const type = typeAt(mod, argument);
  if (type.flags & TypeFlags.StringLiteral) return (type as Sync.StringLiteralType).value;
  if (type.flags & (TypeFlags.ESSymbol | TypeFlags.UniqueESSymbol)) return undefined;
  return textOf(mod, argument);
}

/** `Promise.<method>` of the global `Promise` (not a binding of the project's that spells it so: QA13 #17). */
export function globalPromiseCall(mod: ModuleAnalysis, node: Ast.Node, methods: RegExp): boolean {
  const callee = skipOuter(mod, node);
  if (callee.kind !== mod.kind.PropertyAccessExpression) return false;
  const access = callee as Ast.PropertyAccessExpression;
  return methods.test(access.name.text) && isGlobalObject(mod, access.expression, 'Promise');
}

