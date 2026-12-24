/**
 * The operation a start makes, one of its own for each call, and the promise members read off it.
 */
import type { ExecutorCall, ExecutorMeta, FnNode } from '../analysis-types.ts';
import { constant } from '../analyze-functions.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { DEFINE_PAGES, DEFINE_QUERY, START_PAGES, START_QUERY } from '../../schema/codegen.ts';
import { createSelectionSet, type OperationIR } from '../../ir.ts';
import { keyOf } from '../../shared/node-keys.ts';
import { DefinitionOperations } from './definition-operations.ts';

export abstract class OperationStarts extends DefinitionOperations {
  protected operationsByCall = new Map<string, OperationIR | null>();

  // What only this section calls in the rest of the analysis (the rest is in `AnalysisSurface`).
  /** The `useAction(fn)` call a function literal is given to (in `Actions`). */
  protected abstract actionCall(fn: FnNode): Ast.CallExpression | undefined;
  protected abstract followPromise(promise: Ast.Node, call: Ast.CallExpression, holder: string | undefined, depth: number, seen: Set<string>): void;
  /** A mutation or subscription (in `MutationCalls`). */
  protected abstract executorOperation(call: Ast.CallExpression, executorCall: ExecutorCall): OperationIR;

  protected operationFor(call: Ast.CallExpression): OperationIR | undefined {
    const key = keyOf(call);
    let operation = this.operationsByCall.get(key);
    if (operation !== undefined) return operation ?? undefined;
    this.operationsByCall.set(key, null);
    const entry = this.schema.queryType ? this.generatedEntry(call) : undefined;
    if (entry === DEFINE_QUERY || entry === DEFINE_PAGES) return this.definitionOperation(call, entry);
    // `startQuery(definition, arg)` and `startPages(definition, arg)` run the definition's operation.
    if ((entry === START_QUERY || entry === START_PAGES) && call.arguments[0] && this.facts.isDefinition(this.typeAt(call.arguments[0]))) {
      this.checkHookPlace(call, entry);
      return undefined;
    }
    // `startQuery(todo)`: the object a component was given, read again by its key in a request of its own.
    if (entry === START_QUERY && call.arguments[0] && call.arguments.length <= 2 && this.isKeyedSource(call.arguments[0])) {
      this.checkHookPlace(call, entry);
      const operation = this.createOperation(call, 'query', 'Query', this.schema.queryType!);
      const meta = this.operationMeta.get(operation)!;
      meta.options = call.arguments[1];
      meta.keyed = { source: call.arguments[0] };
      return operation;
    }
    if (entry === START_QUERY && call.arguments.length <= 1 && call.arguments[0]?.kind !== this.kind.SpreadElement) {
      operation = this.createOperation(call, 'query', 'Query', this.schema.queryType!);
      this.operationMeta.get(operation)!.options = call.arguments[0];
      this.readStableUnder(operation, call.arguments[0], `${START_QUERY}()`);
      this.checkHookPlace(call, entry);
      return operation;
    }
    if (entry === START_PAGES) {
      this.checkHookPlace(call, entry);
      return this.pagesOperation(call);
    }
    if (this.schema.queryType && this.isAdhocCall(call)) return this.adhocOperation(call);
    const executor = this.executorCall(call);
    return executor && this.executorOperation(call, executor);
  }

  protected createOperation(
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
      if (!this.isFunctionBoundary(node)) continue;
      boundary ??= node;
      // An action goes by the function it is written in (not by the tuple `const action = useAction(fn)` declares).
      if (!name && this.isFnNode(node) && !this.actionCall(node)) name = this.functionName(node);
      if (name && boundary) break;
    }

    const base = this.qualifiedName(name) + suffix;
    let operationName = base;
    for (let index = 2; this.operations.some((other) => other.name === operationName); index++) {
      operationName = `${base}${index}`;
    }

    const operation: OperationIR = {
      kind: 'operation',
      operation: type,
      name: operationName,
      file: this.file,
      set: createSelectionSet(rootType),
      variables: [],
      start: call.getStart(this.sourceFile),
      end: call.end,
      argsStart: call.expression.end,
    };
    this.operations.push(operation);
    this.operationsByCall.set(keyOf(call), operation);
    this.operationMeta.set(operation, { call, callStart: operation.start, boundary, executor });
    return operation;
  }

  /**
   * TACTIQL1350: a member read off the promise a mutation's call returns (`mutation.addTodo(...).author`,
   * `const { author } = mutation.addTodo(...)`): undefined whatever is selected, so nothing to select. The promise
   * is followed where it goes in the module (QA12 #4): a `const` holding it, a function returning it and its calls,
   * either side of `?:`, `??`, `||`, `&&`, `Promise.all([...])` and its kin, which are promises too. `await` and
   * an argument of another call (`use(promise)`) end it; `.then`, `.catch`, `.finally` are the promise's own, also
   * written `['then']` (QA12 #5), as is what every object has (`toString`, a symbol: QA13 #12). A `let` set again later
   * may hold the promise or what replaced it: said, a warning. Followed too (QA13 #11): `Promise.resolve(promise)`,
   * `.finally(...)`, an element of an array it was put in (`const [pending] = [promise]`), a function called on the
   * spot that returns it. Where it goes beyond that (a ref, state), a read of a field of the result off a value typed
   * as the promise is reported by that type (`promiseTyped`). `Promise` is the library's only when it is the global.
   */
  protected checkPromiseMember(call: Ast.CallExpression): void {
    this.followPromise(call, call, undefined, 0, new Set());
  }

  /** What a member read off a promise names: a name, a literal or constant key (QA13 #12); undefined for a symbol or a key the checker cannot name. */
  protected promiseMemberName(node: Ast.Node): string | undefined {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    if (node.kind === k.PropertyAccessExpression) {
      const name = (node as Ast.PropertyAccessExpression).name;
      return this.nameOfProperty(name) ?? this.text(name);
    }
    const argument = this.skipOuter((node as Ast.ElementAccessExpression).argumentExpression);
    if (argument.kind === k.StringLiteral || argument.kind === k.NoSubstitutionTemplateLiteral || argument.kind === k.NumericLiteral) {
      return (argument as Ast.StringLiteral).text;
    }
    const type = this.typeAt(argument);
    if (type.flags & TypeFlags.StringLiteral) return (type as Sync.StringLiteralType).value;
    if (type.flags & (TypeFlags.ESSymbol | TypeFlags.UniqueESSymbol)) return undefined;
    return this.text(argument);
  }

  /** `Promise.<method>` of the global `Promise` (not a binding of the project's that spells it so: QA13 #17). */
  protected globalPromiseCall(node: Ast.Node, methods: RegExp): boolean {
    const callee = this.skipOuter(node);
    if (callee.kind !== this.kind.PropertyAccessExpression) return false;
    const access = callee as Ast.PropertyAccessExpression;
    return methods.test(access.name.text) && this.isGlobalObject(access.expression, 'Promise');
  }
}
