/** Calls of a field with arguments that is no longer on its object: `const { todos } = query; todos({ limit: 1 })`. */
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { CallLike } from '../analysis-types.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, prefetchTypes, symbolAt, typeAt } from '../checker-access.ts';
import { shortText } from '../provenance.ts';
import { calledOfPick } from '../callbacks/passed-through.ts';
import { holderOf } from '../selections.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { unionMembers } from '../packages/row-types.ts';

/** The methods of every function, which a field's type (the value and a function) lets the code call. */
const FUNCTION_METHODS = new Set(['bind', 'call', 'apply']);

/**
 * A field whose arguments are optional, called where it was taken out of its object (`const { todos } = query;
 * todos({ limit: 1 })`, a prop typed `Todo['tags']`), which its type allows: TACTIQL1002. What was taken out is the field
 * read with no arguments, and at run time a value, not a function; only a call on the data is compiled to the read
 * of its own response key. Whether that is what this call is.
 */
export function fieldCalledApart(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  const k = mod.kind;
  const callee = skipOuter(mod, call.expression);
  if (mod.provenance.has(keyOf(callee)) || mod.rejectedFields.has(keyOf(callee))) return false;
  const member = calleeMember(mod, callee);
  if (member && mod.facts.direct(typeAt(mod, member.receiver)).length) return false;
  if (!isCallableField(mod, callee)) return false;
  if (mod.saidApart.has(keyOf(call))) return true;
  mod.saidApart.add(keyOf(call));
  // (`todo.replies({ first: 3 })` of a parameter typed `Pick<Todo, 'replies'>`: its type is what to change.)
  if (calledOfPick(mod, call)) return true;
  const name = callee.kind === k.Identifier ? declarationOf(mod, callee) : undefined;
  const args = `(${call.arguments.map((argument) => shortText(mod, argument)).join(', ')})`;
  let write: string;
  if (name?.kind === k.BindingElement && name.parent?.parent?.kind === k.VariableDeclaration) {
    const holder = holderOf(mod, name);
    write = `Call it on its object: ${holder.text}.${nameOfProperty(mod, (name as Ast.BindingElement).propertyName ?? (name as Ast.BindingElement).name) ?? textOf(mod, callee)}${args}${holder.how}`;
  } else if (name?.kind === k.VariableDeclaration && (name as Ast.VariableDeclaration).initializer) {
    // (`const load = todo.comments.bind(todo)`: said at the bind, see `methodOfField`.)
    if (methodOfField(mod, skipOuter(mod, (name as Ast.VariableDeclaration).initializer!))) return true;
    write = `Call it on its object: ${shortText(mod, (name as Ast.VariableDeclaration).initializer!)}${args}`;
  } else {
    write = 'Call it where the data is and pass what it returns, or pass the data and call it on that';
  }
  reportAt(mod, 'error', codes.argsNotCalled, call,
    `"${shortText(mod, callee)}" is a field taken out of its object: what it gives with no arguments, no function, so this call would fail at run time ` +
      `and no query asks for it. ${write}.`,
    { recipe: 'call-on-data' });
  return true;
}

/** Whether an expression is a field that takes arguments, by its type: `$Field` of the generated module, the value and a function of the arguments. */
function isCallableField(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  return unionMembers(mod, [typeAt(mod, node)]).some((type) => !!(type.flags & TypeFlags.Intersection) &&
    (type as Sync.UnionOrIntersectionType).getTypes().some((part) => !!(part.flags & TypeFlags.Object) &&
      part.getSymbol()?.declarations.some((handle) => handle.path === mod.host.generatedPath && handle.kind === mod.kind.FunctionType)));
}

/** The field a call of a function's own method is on (`todo.comments.bind(todo)`, `.call(todo, args)`), which the data does not have. */
function methodOfField(mod: ModuleAnalysis, node: Ast.Node): Ast.Node | undefined {
  if (node.kind !== mod.kind.CallExpression) return undefined;
  const member = calleeMember(mod, skipOuter(mod, (node as Ast.CallExpression).expression));
  return member?.name && FUNCTION_METHODS.has(member.name) && isCallableField(mod, member.receiver) ? member.receiver : undefined;
}

/** Says a call of `bind`, `call` or `apply` on a field: what the field holds is data, no function (TACTIQL1002). */
function reportFieldMethod(mod: ModuleAnalysis, call: Ast.CallExpression): void {
  const field = methodOfField(mod, call);
  if (!field) return;
  const method = calleeMember(mod, skipOuter(mod, call.expression))!.name!;
  // What it would be given: `.call(todo, args)`, `.bind(todo)(args)`.
  const outer = method === 'bind' && call.parent?.kind === mod.kind.CallExpression && same((call.parent as Ast.CallExpression).expression, call) ? call.parent as Ast.CallExpression : undefined;
  const args = method === 'apply' ? '...' : [...call.arguments.slice(1), ...outer?.arguments ?? []].map((argument) => shortText(mod, argument)).join(', ');
  reportAt(mod, 'error', codes.argsNotCalled, call,
    `"${shortText(mod, field)}" is data, not a function, so it has no "${method}": this call would fail at run time. ` +
      `Call the field itself, with its arguments: ${shortText(mod, field)}(${args})`,
    { recipe: 'call-on-data' });
}

/** Every such call of the module (see `fieldCalledApart`): one that gives no schema data is resolved by nothing else. */
export function checkFieldCalls(mod: ModuleAnalysis, calls: readonly CallLike[]): void {
  if (!mod.schema.hasCallableField()) return;
  const k = mod.kind;
  const methods = calls.filter((call): call is Ast.CallExpression => call.kind === k.CallExpression &&
    FUNCTION_METHODS.has(calleeMember(mod, skipOuter(mod, (call as Ast.CallExpression).expression))?.name ?? ''));
  prefetchTypes(mod, methods.map((call) => calleeMember(mod, skipOuter(mod, call.expression))!.receiver));
  for (const call of methods) reportFieldMethod(mod, call);
  const { TypeFlags } = mod.host.backend.sync;
  const apart = calls.filter((call): call is Ast.CallExpression => {
    if (call.kind !== k.CallExpression) return false;
    const callee = skipOuter(mod, (call as Ast.CallExpression).expression);
    // (A function of the module, or an import, is no field.)
    if (callee.kind === k.Identifier) return !!symbolAt(mod, callee)?.declarations.some(({ kind }) => kind === k.BindingElement || kind === k.Parameter || kind === k.VariableDeclaration);
    return callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression;
  });
  prefetchTypes(mod, apart.map((call) => skipOuter(mod, call.expression)));
  for (const call of apart) if (!(typeAt(mod, skipOuter(mod, call.expression)).flags & TypeFlags.Any)) fieldCalledApart(mod, call);
}

