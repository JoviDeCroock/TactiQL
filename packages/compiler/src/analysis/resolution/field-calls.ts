/** Calls of a field with arguments that is no longer on its object: `const { todos } = query; todos({ limit: 1 })`. */
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { CallLike } from '../analysis-types.ts';
import { PagesData } from './pages-data.ts';

/** The methods of every function, which a field's type (the value and a function) lets the code call. */
const FUNCTION_METHODS = new Set(['bind', 'call', 'apply']);

export abstract class FieldCalls extends PagesData {
  /** The calls `fieldCalledApart` reported. */
  private readonly saidApart = new Set<string>();

  /**
   * A field whose arguments are optional, called where it was taken out of its object (`const { todos } = query;
   * todos({ limit: 1 })`, a prop typed `Todo['tags']`), which its type allows: TACTIQL1002. What was taken out is the field
   * read with no arguments, and at run time a value, not a function; only a call on the data is compiled to the read
   * of its own response key. Whether that is what this call is.
   */
  protected fieldCalledApart(call: Ast.CallExpression): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const callee = this.skipOuter(call.expression);
    if (this.provenance.has(keyOf(callee)) || this.rejectedFields.has(keyOf(callee))) return false;
    const member = this.calleeMember(callee);
    if (member && this.facts.direct(this.typeAt(member.receiver)).length) return false;
    if (!this.isCallableField(callee)) return false;
    if (this.saidApart.has(keyOf(call))) return true;
    this.saidApart.add(keyOf(call));
    const name = callee.kind === k.Identifier ? this.declarationOf(callee) : undefined;
    const args = `(${call.arguments.map((argument) => this.shortText(argument)).join(', ')})`;
    let write: string;
    if (name?.kind === k.BindingElement && name.parent?.parent?.kind === k.VariableDeclaration) {
      const holder = this.holderOf(name);
      write = `Call it on its object: ${holder.text}.${this.nameOfProperty((name as Ast.BindingElement).propertyName ?? (name as Ast.BindingElement).name) ?? this.text(callee)}${args}${holder.how}`;
    } else if (name?.kind === k.VariableDeclaration && (name as Ast.VariableDeclaration).initializer) {
      // (`const load = todo.comments.bind(todo)`: said at the bind, see `methodOfField`.)
      if (this.methodOfField(this.skipOuter((name as Ast.VariableDeclaration).initializer!))) return true;
      write = `Call it on its object: ${this.shortText((name as Ast.VariableDeclaration).initializer!)}${args}`;
    } else {
      write = 'Call it where the data is and pass what it returns, or pass the data and call it on that';
    }
    this.report('error', codes.argsNotCalled, call,
      `"${this.shortText(callee)}" is a field taken out of its object: what it gives with no arguments, no function, so this call would fail at run time ` +
        `and no query asks for it. ${write}.`,
      { recipe: 'call-on-data' });
    return true;
  }

  /** Whether an expression is a field that takes arguments, by its type: `$Field` of the generated module, the value and a function of the arguments. */
  private isCallableField(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    return this.unionMembers([this.typeAt(node)]).some((type) => !!(type.flags & TypeFlags.Intersection) &&
      (type as Sync.UnionOrIntersectionType).getTypes().some((part) => !!(part.flags & TypeFlags.Object) &&
        part.getSymbol()?.declarations.some((handle) => handle.path === this.host.generatedPath && handle.kind === this.kind.FunctionType)));
  }

  /** The field a call of a function's own method is on (`todo.comments.bind(todo)`, `.call(todo, args)`), which the data does not have. */
  private methodOfField(node: Ast.Node): Ast.Node | undefined {
    if (node.kind !== this.kind.CallExpression) return undefined;
    const member = this.calleeMember(this.skipOuter((node as Ast.CallExpression).expression));
    return member?.name && FUNCTION_METHODS.has(member.name) && this.isCallableField(member.receiver) ? member.receiver : undefined;
  }

  /** Says a call of `bind`, `call` or `apply` on a field: what the field holds is data, no function (TACTIQL1002). */
  private reportFieldMethod(call: Ast.CallExpression): void {
    const field = this.methodOfField(call);
    if (!field) return;
    const method = this.calleeMember(this.skipOuter(call.expression))!.name!;
    // What it would be given: `.call(todo, args)`, `.bind(todo)(args)`.
    const outer = method === 'bind' && call.parent?.kind === this.kind.CallExpression && same((call.parent as Ast.CallExpression).expression, call) ? call.parent as Ast.CallExpression : undefined;
    const args = method === 'apply' ? '...' : [...call.arguments.slice(1), ...outer?.arguments ?? []].map((argument) => this.shortText(argument)).join(', ');
    this.report('error', codes.argsNotCalled, call,
      `"${this.shortText(field)}" is data, not a function, so it has no "${method}": this call would fail at run time. ` +
        `Call the field itself, with its arguments: ${this.shortText(field)}(${args})`,
      { recipe: 'call-on-data' });
  }

  /** Every such call of the module (see `fieldCalledApart`): one that gives no schema data is resolved by nothing else. */
  protected checkFieldCalls(calls: readonly CallLike[]): void {
    if (!this.schema.hasCallableField()) return;
    const k = this.kind;
    const methods = calls.filter((call): call is Ast.CallExpression => call.kind === k.CallExpression &&
      FUNCTION_METHODS.has(this.calleeMember(this.skipOuter((call as Ast.CallExpression).expression))?.name ?? ''));
    this.prefetchTypes(methods.map((call) => this.calleeMember(this.skipOuter(call.expression))!.receiver));
    for (const call of methods) this.reportFieldMethod(call);
    const { TypeFlags } = this.host.backend.sync;
    const apart = calls.filter((call): call is Ast.CallExpression => {
      if (call.kind !== k.CallExpression) return false;
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      // (A function of the module, or an import, is no field.)
      if (callee.kind === k.Identifier) return !!this.symbolAt(callee)?.declarations.some(({ kind }) => kind === k.BindingElement || kind === k.Parameter || kind === k.VariableDeclaration);
      return callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression;
    });
    this.prefetchTypes(apart.map((call) => this.skipOuter(call.expression)));
    for (const call of apart) if (!(this.typeAt(this.skipOuter(call.expression)).flags & TypeFlags.Any)) this.fieldCalledApart(call);
  }
}
