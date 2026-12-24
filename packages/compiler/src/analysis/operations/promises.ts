/**
 * Data awaited: promises handed on, `use()`, `Promise.all`, and those that cannot be followed.
 */
import { PROMISE_OWN_MEMBERS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { OperationStarts } from './operation-starts.ts';

export abstract class Promises extends OperationStarts {
  /** Members read off a mutation's promise already reported, by node (see `followPromise`, `promiseTyped`). */
  private promiseReported = new Set<string>();
  /** The references to a binding in its module, but its declaration (in `ArgumentSites`). */
  protected abstract usesOf(name: Ast.Identifier): Ast.Node[];

  /**
   * A field of a mutation's result read off a value typed as the promise of it, where following the promise did not
   * reach (a ref's `current`, state): undefined as well (QA13 #11). Only fields of the call's result type are looked
   * at, and only where the value's type is a promise of schema data that has no member of that name.
   */
  protected promiseTyped(call: Ast.CallExpression): void {
    const k = this.kind;
    const executor = this.operationMeta.get(this.operationsByCall.get(keyOf(call))!)?.executor;
    const target = executor?.target && this.schema.schema.getType(executor.target.type);
    const fields = target && 'getFields' in target ? new Set(Object.keys((target as { getFields(): object }).getFields())) : undefined;
    if (!fields?.size) return;
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.PropertyAccessExpression || (node.kind === k.ElementAccessExpression &&
          this.skipOuter((node as Ast.ElementAccessExpression).argumentExpression).kind === k.StringLiteral)) {
        const name = this.promiseMemberName(node);
        if (name !== undefined && fields.has(name) && !this.promiseReported.has(keyOf(node))) {
          const receiver = (node as Ast.PropertyAccessExpression).expression;
          const type = this.checker.getNonNullableType(this.typeAt(receiver));
          // Each type it may be a promise without that member, one of schema data: a `let` that may hold something else is a warning where it is followed.
          const members = type.flags & this.host.backend.sync.TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
          const awaited = members.map((member) => this.checker.getAwaitedType(member));
          if (members.every((member, index) => awaited[index] && awaited[index]!.id !== member.id && !this.facts.propertySymbol(member, name)) &&
              awaited.some((each) => each && this.facts.direct(this.checker.getNonNullableType(each)).length)) {
            this.promiseReported.add(keyOf(node));
            const text = this.text(receiver);
            const access = /^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
            this.report('error', codes.mutationPromiseMember, node,
              `"${name}" is read off "${text}", which holds a promise (${this.checker.typeToString(type)}), as a mutation's call returns, not its result: ` +
              `it is undefined, whatever the mutation selects. Await it first, (await ${text})${access}, ` +
              `or take it in .then((result) => result${access}).`, { recipe: 'await-first' });
          }
        }
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
  }

  protected followPromise(promise: Ast.Node, call: Ast.CallExpression, holder: string | undefined, depth: number, seen: Set<string>): void {
    const k = this.kind;
    const key = keyOf(promise);
    if (depth > 8 || seen.has(key)) return;
    seen.add(key);
    let node: Ast.Node = promise;
    while (node.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.NonNullExpression ||
      node.parent.kind === k.AsExpression || node.parent.kind === k.SatisfiesExpression)) node = node.parent;
    const parent = node.parent;
    if (!parent) return;
    const next = (to: Ast.Node, through?: string) => this.followPromise(to, call, through ?? holder, depth + 1, seen);
    // Either side of a choice: what the expression may give.
    if (parent.kind === k.ConditionalExpression && !same((parent as Ast.ConditionalExpression).condition, node)) return next(parent);
    if (parent.kind === k.BinaryExpression) {
      const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
      if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) return next(parent);
      return;
    }
    // `Promise.all([call])` and its kin: a promise of a list of results.
    if (parent.kind === k.ArrayLiteralExpression && parent.parent?.kind === k.CallExpression &&
        this.globalPromiseCall((parent.parent as Ast.CallExpression).expression, /^(all|allSettled|race|any)$/)) {
      return next(parent.parent, this.text(parent.parent as Ast.Node));
    }
    // `Promise.resolve(promise)`: the same promise (QA13 #11).
    if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node) &&
        this.globalPromiseCall((parent as Ast.CallExpression).expression, /^resolve$/)) {
      return next(parent, `Promise.resolve(${this.text(node)})`);
    }
    // An element of an array it was put in: `const [pending] = [promise]`, or `list[0]` of `const list = [promise]`.
    if (parent.kind === k.ArrayLiteralExpression) {
      const elements = (parent as Ast.ArrayLiteralExpression).elements;
      const index = elements.findIndex((element) => same(element, node));
      if (index < 0 || elements.slice(0, index).some((element) => element.kind === k.SpreadElement)) return;
      let list: Ast.Node = parent;
      while (list.parent && this.isWrapper(list.parent)) list = list.parent;
      const declaration = list.parent?.kind === k.VariableDeclaration && same((list.parent as Ast.VariableDeclaration).initializer, list)
        ? list.parent as Ast.VariableDeclaration : undefined;
      if (!declaration || !this.isConstName(declaration.name)) return;
      if (declaration.name.kind === k.ArrayBindingPattern) {
        const element = (declaration.name as Ast.ArrayBindingPattern).elements[index] as Ast.BindingElement | undefined;
        if (!element || element.kind !== k.BindingElement || element.dotDotDotToken || element.name?.kind !== k.Identifier) return;
        for (const use of this.usesOf(element.name as Ast.Identifier)) next(use, (element.name as Ast.Identifier).text);
      } else if (declaration.name.kind === k.Identifier) {
        const name = declaration.name as Ast.Identifier;
        for (const use of this.usesOf(name)) {
          const user = use.parent;
          if (user?.kind !== k.ElementAccessExpression || !same((user as Ast.ElementAccessExpression).expression, use)) continue;
          const at = this.skipOuter((user as Ast.ElementAccessExpression).argumentExpression);
          if (at.kind === k.NumericLiteral && Number((at as Ast.NumericLiteral).text) === index) next(user, `${name.text}[${index}]`);
        }
      }
      return;
    }
    const members: { name: string; at: Ast.Node }[] = [];
    if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, node)) {
      const name = (parent as Ast.PropertyAccessExpression).name;
      members.push({ name: this.nameOfProperty(name) ?? this.text(name), at: parent });
    } else if (parent.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, node)) {
      const name = this.promiseMemberName(parent);
      if (name !== undefined) members.push({ name, at: parent });
    } else if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node)) {
      const declaration = parent as Ast.VariableDeclaration;
      if (declaration.name.kind === k.ObjectBindingPattern) {
        for (const element of (declaration.name as Ast.ObjectBindingPattern).elements) {
          const name = (element.propertyName ?? element.name) as Ast.Node;
          members.push({ name: name.kind === k.StringLiteral ? (name as Ast.StringLiteral).text : this.text(name), at: element });
        }
      } else if (declaration.name.kind === k.ArrayBindingPattern) {
        (declaration.name as Ast.ArrayBindingPattern).elements.forEach((element, index) => {
          if ((element as Ast.Node).kind !== k.OmittedExpression) members.push({ name: String(index), at: element });
        });
      } else if (declaration.name.kind === k.Identifier) {
        // A name holding it: each place it is read. A `let` set again may hold something else there.
        const name = declaration.name as Ast.Identifier;
        const again = this.reassigned(declaration);
        const settled = again === undefined || (Array.isArray(again) && !again.length);
        for (const use of this.usesOf(name)) {
          if (settled) next(use, name.text);
          else this.followMaybePromise(use, call, name.text);
        }
      }
    } else if (parent.kind === k.ReturnStatement || (parent.kind === k.ArrowFunction && same((parent as Ast.ArrowFunction).body, node))) {
      // Returned: each call of the function in the module gives the promise (an async function's, a promise of it, the same).
      const fn = parent.kind === k.ArrowFunction ? parent : this.functionOf(parent);
      const name = fn && this.ownNameNode(fn);
      // Called on the spot: `(async () => mutation.addTodo(...))()` (QA13 #11).
      let called: Ast.Node | undefined = fn;
      while (called?.parent && this.isWrapper(called.parent)) called = called.parent;
      if (fn && !name && called?.parent?.kind === k.CallExpression && same((called.parent as Ast.CallExpression).expression, called)) {
        next(called.parent, this.text(called.parent));
      }
      if (name) {
        for (const use of this.usesOf(name)) {
          const user = use.parent;
          if (user?.kind === k.CallExpression && same((user as Ast.CallExpression).expression, use)) next(user, `${name.text}()`);
        }
      }
    }
    for (const member of members) {
      if (PROMISE_OWN_MEMBERS.has(member.name)) {
        // `.finally(...)` gives a promise of the same result.
        const user = member.at.parent;
        if (member.name === 'finally' && user?.kind === k.CallExpression && same((user as Ast.CallExpression).expression, member.at)) next(user, this.text(user));
        continue;
      }
      if (this.promiseReported.has(keyOf(member.at))) continue;
      this.promiseReported.add(keyOf(member.at));
      const callText = `${this.text(call.expression)}(...)`;
      const off = !holder ? `the promise ${callText} returns`
        : /^Promise\./.test(holder) ? `"${holder}", a promise of what ${callText} resolves to` : `"${holder}", the promise ${callText} returns`;
      const awaited = holder ?? callText;
      const access = /^[A-Za-z_$][\w$]*$/.test(member.name) ? `.${member.name}` : `[${/^\d+$/.test(member.name) ? member.name : JSON.stringify(member.name)}]`;
      this.report('error', codes.mutationPromiseMember, member.at,
        `"${member.name}" is read off ${off} (a mutation's call is sent and resolves later), not off its result: it is undefined, ` +
        `whatever the mutation selects. Await it first, (await ${awaited})${access}, or take it in .then((result) => result${access}).`,
        { recipe: 'await-first' });
    }
  }

  /** A read of a `let` that held a mutation's promise and is set again: the compiler cannot tell which it holds there (see `followPromise`). */
  private followMaybePromise(use: Ast.Node, call: Ast.CallExpression, name: string): void {
    const k = this.kind;
    const parent = use.parent;
    const member = parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, use)
      ? this.text((parent as Ast.PropertyAccessExpression).name)
      : parent?.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, use)
        ? this.text((parent as Ast.ElementAccessExpression).argumentExpression).replace(/^(['"`])(.*)\1$/, '$2')
        : undefined;
    if (member === undefined || PROMISE_OWN_MEMBERS.has(member) || this.promiseReported.has(keyOf(parent!))) return;
    this.promiseReported.add(keyOf(parent!));
    const callText = `${this.text(call.expression)}(...)`;
    this.report('warning', codes.mutationPromiseMember, parent!,
      `"${member}" is read off "${name}", which holds the promise ${callText} returns or what it is set to later: the compiler cannot tell which ` +
      `here, and off the promise it is undefined, whatever the mutation selects. Await the call where it is made (let ${name} = await ${callText}), ` +
      `or read it in .then((result) => result.${member}).`, { recipe: 'await-first' });
  }
}
