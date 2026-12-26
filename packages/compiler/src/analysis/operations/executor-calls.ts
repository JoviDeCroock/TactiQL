/**
 * Calls that start a query or a mutation: the executor, its key, and whether the call is pure.
 */
import type { ExecutorCall } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isFunctionBoundary, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { symbolAt, typeAt } from '../checker-access.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { isAssignment } from '../bindings/assignments.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';

/** The api's calls the runtime loads with `installApiCalls()` (see `readsOfApi`). */
const API_CALLS: ReadonlySet<string> = new Set(['preload', 'pages', 'watch', 'setDirectives']);

/** The api's members a module installs a part of the runtime for: `accept`, and its calls. */
const API_MEMBERS: readonly string[] = ['accept', ...API_CALLS];

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/** Which entry point of the generated module a call calls (`startQuery`, `refetch`, ...), if any. */
export function generatedEntry(mod: ModuleAnalysis, call: Ast.CallExpression): string | undefined {
  const callee = skipOuter(mod, call.expression);
  const k = mod.kind;
  let nameNode: Ast.Node;
  const member = calleeMember(mod, callee);
  if (callee.kind === k.Identifier) nameNode = callee;
  else if (member?.name !== undefined) nameNode = member.nameNode;
  else return undefined;
  let symbol = symbolAt(mod, nameNode);
  if (!symbol) return undefined;
  if (symbol.flags & mod.host.backend.sync.SymbolFlags.Alias) symbol = mod.facts.aliased(symbol);
  return symbol.declarations.some((declaration) => declaration.path === mod.host.generatedPath) ? symbol.name : undefined;
}

/**
 * `executor.field(...)` where the receiver is the generated `$Mutation` /
 * `$Subscription` interface. Detected by type, so an executor passed around (as a
 * prop, say) still compiles.
 */
export function executorCall(mod: ModuleAnalysis, call: Ast.CallExpression): ExecutorCall | undefined {
  const k = mod.kind;
  const callee = skipOuter(mod, call.expression);
  if (callee.kind !== k.PropertyAccessExpression && callee.kind !== k.ElementAccessExpression) return undefined;
  const receiver = (callee as Ast.PropertyAccessExpression).expression;
  const kind = mod.facts.executorKind(typeAt(mod, receiver));
  if (!kind) return undefined;
  const name =
    callee.kind === k.PropertyAccessExpression
      ? nameOfProperty(mod, (callee as Ast.PropertyAccessExpression).name)
      : executorKey(mod, (callee as Ast.ElementAccessExpression).argumentExpression);
  const root = kind === 'mutation' ? mod.schema.mutationType : mod.schema.subscriptionType;
  const field = name === undefined || !root ? undefined : mod.schema.field(root, name);
  return field && { kind, field, receiver };
}

/**
 * The field an element access on an executor picks: `executor['field']`, or a key
 * the checker types as one string literal. The key is dropped from the compiled
 * call, so it must not have effects; anything else cannot become an operation.
 */
function executorKey(mod: ModuleAnalysis, key: Ast.Node): string | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, key);
  if (node.kind === k.StringLiteral || node.kind === k.NoSubstitutionTemplateLiteral) return (node as Ast.StringLiteral).text;
  const type = typeAt(mod, node);
  if (isEffectFree(mod, node) && type.flags & mod.host.backend.sync.TypeFlags.StringLiteral) {
    return (type as Sync.StringLiteralType).value;
  }
  reportAt(mod, 'error', codes.executorKey, key,
    `"${textOf(mod, key)}" does not name one mutation or subscription field. Call the field by name, like ` +
    'executor.field({ ... }), or index with a constant (const field = \'name\'): every call site is compiled into one operation.');
  return undefined;
}

/** An expression that can be evaluated any number of times, or not at all: a name or a property chain. */
export function isEffectFree(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (node.kind === k.Identifier || node.kind === k.ThisKeyword) return true;
  return node.kind === k.PropertyAccessExpression && isEffectFree(mod, (node as Ast.PropertyAccessExpression).expression);
}

/**
 * An expression that dropping from the compiled code loses nothing: no calls,
 * assignments, updates, `delete`, `await` or `yield` anywhere in it.
 */
export function isPure(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const k = mod.kind;
  let pure = true;
  const visit = (node: Ast.Node) => {
    if (!pure) return;
    switch (node.kind) {
      case k.CallExpression:
      case k.NewExpression:
      case k.TaggedTemplateExpression:
      case k.DeleteExpression:
      case k.AwaitExpression:
      case k.YieldExpression:
      case k.PostfixUnaryExpression:
        pure = false;
        return;
      case k.PrefixUnaryExpression: {
        const operator = (node as Ast.PrefixUnaryExpression).operator;
        if (operator === k.PlusPlusToken || operator === k.MinusMinusToken) pure = false;
        break;
      }
      case k.BinaryExpression:
        if (isAssignment(mod, node)) pure = false;
        break;
    }
    // Function literals in a key are values; their bodies do not run here.
    if (!isFunctionBoundary(mod, node)) node.forEachChild(visit);
  };
  visit(expression);
  return pure;
}

/**
 * Which members the module reads off what `connect(client)` returns that the runtime loads where
 * they are used, each installed in the module that reads it (see `compileModule`). `accept`
 * (`api.accept(result)`, `const { accept } = api`): the store of mutations applies the result.
 * Also off a type made of the api's (`Pick<typeof api, 'accept'>`), or one the project writes for
 * what it is handed (`{ accept(result: unknown): void }`), which an api may be: a store too many
 * costs its bytes, one too few throws. `calls`: `preload`, `pages`, `watch` or `setDirectives`,
 * read off the api or a type made of its (their names are common: `book.pages` is no call). Only
 * reads with these names ask the checker. One it cannot see (`api['accept']`) throws at run time,
 * naming the import.
 */
export function readsOfApi(mod: ModuleAnalysis): { accept: boolean; calls: boolean } {
  const found = { accept: false, calls: false };
  const text = mod.sourceFile.text;
  if (!API_MEMBERS.some((name) => text.includes(name))) return found;
  const k = mod.kind;
  const ofApi = (holder: Sync.Type, name: string) =>
    mod.facts.isApi(holder) || !!mod.checker.getPropertyOfType(withoutNullish(mod, holder), name)?.declarations.some((handle) => {
      if (handle.path === mod.host.generatedPath) return true;
      if (name !== 'accept' || isExternalPath(handle.path)) return false;
      const kind = handle.resolve()?.kind;
      return kind === k.MethodSignature || kind === k.PropertySignature;
    });
  const note = (name: string, holder: () => Sync.Type) => {
    const which = name === 'accept' ? 'accept' : API_CALLS.has(name) ? 'calls' : undefined;
    if (which && !found[which] && ofApi(holder(), name)) found[which] = true;
  };
  const visit = (node: Ast.Node): void => {
    if (found.accept && found.calls) return;
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      note(access.name.text, () => typeAt(mod, access.expression));
    } else if (node.kind === k.BindingElement && node.parent?.kind === k.ObjectBindingPattern) {
      const element = node as Ast.BindingElement;
      const name = nameOfProperty(mod, (element.propertyName ?? element.name) as Ast.PropertyName);
      if (name !== undefined) note(name, () => typeAt(mod, node.parent!));
    }
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
  return found;
}

