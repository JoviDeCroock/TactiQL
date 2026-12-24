/**
 * The fragments a JSX element spreads on its props (`spreadsForTag`), and arguments whose types are erased.
 */
import type { CallLike, FnNode, Input } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { PickedValues } from './picked-values.ts';

export abstract class TagSpreads extends PickedValues {
  protected abstract tagInputs(node: Ast.TaggedTemplateExpression): Ast.Expression[];

  protected checkErasedArguments(node: CallLike, fn: FnNode, inputs: readonly Input[]): void {
    const k = this.kind;
    const shift = this.hasOwnThis(fn) ? 1 : 0;
    if (this.isCallLike(node) && node.arguments?.some((arg) => arg.kind === k.SpreadElement)) {
      // A spread can pass callbacks in a tuple or a list. A list made by a
      // function has no elements to inspect here, but it has an item type.
      let index = shift;
      for (const arg of node.arguments) {
        if (arg.kind !== k.SpreadElement) {
          this.checkErasedArgument(node, fn, arg, index++);
          continue;
        }
        const list = (arg as Ast.SpreadElement).expression;
        const items = this.spreadItems(list);
        if (items) {
          for (const item of items) this.checkErasedArgument(node, fn, item, index++);
        } else {
          const type = this.constraintOf(this.withoutNullish(this.typeAt(list)));
          let after = index;
          for (const member of this.unionMembers([type])) {
            if (this.checker.isTupleType(member)) {
              let at = index;
              for (const item of this.listItemTypes(member)) this.checkErasedArgument(node, fn, list, at++, undefined, item);
              after = Math.max(after, at);
            } else {
              // A spread of unknown length goes into a rest parameter.
              for (const item of this.spreadElementTypes(member)) this.checkErasedArgument(node, fn, list, index, undefined, item);
            }
          }
          index = after;
        }
      }
      return;
    }
    if (inputs.length > 1 && fn.parameters.length > 1) {
      // Fetch the parameter types we will compare in one request. Several
      // members of an object literal can belong to the same parameter.
      const parameters = new Set<Ast.ParameterDeclaration>();
      for (const { index, expression } of inputs) {
        const parameter = fn.parameters[index + shift];
        if (parameter && this.mayEraseInput(parameter, expression)) parameters.add(parameter);
      }
      if (parameters.size > 1) this.prefetchTypes([...parameters]);
    }
    for (const input of inputs) this.checkErasedArgument(node, fn, input.expression, input.index + shift, input.name);
    if (!this.isCallLike(node)) return;
    // callInputs takes object literals apart and leaves function literals to
    // the callback analysis. Check those and the members it does not list.
    node.arguments?.forEach((argument, at) => {
      const index = at + shift;
      if (this.isFunctionLiteral(argument)) this.checkErasedArgument(node, fn, argument, index);
      const literal = this.skipOuter(argument);
      if (literal.kind === k.ObjectLiteralExpression && (literal as Ast.ObjectLiteralExpression).properties.some((p) =>
        p.kind === k.MethodDeclaration || p.kind === k.GetAccessor)) this.checkErasedArgument(node, fn, argument, index);
    });
  }

  /** What a spread of an iterable yields. The value a generator returns
   * with done: true never becomes an argument. */
  private spreadElementTypes(type: Sync.Type): Sync.Type[] {
    if (this.facts.isList(type)) return this.listItemTypes(type);
    const iterator = this.checker.getPropertiesOfType(type).find((p) => /^__@iterator\b/.test(p.name));
    if (!iterator) return [];
    const returns = (method: Sync.Type) =>
      this.unionMembers(this.facts.callSignaturesOf(method).map((s) => this.checker.getReturnTypeOfSignature(s)));
    const items: Sync.Type[] = [];
    for (const object of returns(this.facts.typesOfSymbols([iterator])[0]!)) {
      const next = this.facts.propertyType(object, 'next');
      if (!next) continue;
      for (const result of returns(next)) {
        const done = this.facts.propertyType(result, 'done');
        if (done?.isBooleanLiteralType() && done.value) continue;
        const value = this.facts.propertyType(result, 'value');
        if (value) items.push(value);
      }
    }
    return items;
  }

  /**
   * A tagged template (`tag\`${todo}\``) is a call of its tag with the strings, then each substitution: what each
   * function the tag may be reads of the parameter a substitution lands on is spread on it, as for a call (see
   * `spreadCallees`, `spreadEach`). A tag the compiler cannot follow, handed schema data, is TACTIQL1055; one of a
   * library or a value of a function type, what its type says the parameter is (see `sinkInput`).
   */
  protected spreadsForTag(node: Ast.TaggedTemplateExpression): void {
    const k = this.kind;
    const values = this.tagInputs(node);
    // Substitution `n` is argument `n + 1`: the strings come first.
    const handed = values.flatMap((expression, at) =>
      this.carriedAt(expression).length > 0 || this.mayHoldSchema(expression) ? [{ index: at + 1, expression }] : []);
    if (!handed.length) return;
    const call = node as unknown as CallLike;
    const found = this.functionsCalled(node.tag);
    const fns = [...found.fns];
    let unknown = found.unknown;
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      fns.push(...binders.fns);
      unknown ??= binders.unknown ?? (binders.overflow ? node.tag : undefined);
    }
    // A binding declared without a value (`declare const tag: Tag`): what its type says, as for a call (see `spreadCallees`).
    const bare = this.skipOuter(node.tag);
    const declaration = bare.kind === k.Identifier ? this.declarationOf(bare) : undefined;
    if (unknown && same(this.skipOuter(unknown), bare) && !fns.length && !found.params.length &&
        declaration?.kind === k.VariableDeclaration && !(declaration as Ast.VariableDeclaration).initializer) unknown = undefined;
    if (unknown && !this.mayBeProjectFunction(node.tag)) unknown = undefined;
    if (unknown) {
      this.reportUnresolved(node, unknown);
      return;
    }
    if (!fns.length) {
      // A library's tag, or a value of a function type: what its type says each parameter takes.
      for (const { index, expression } of handed) {
        const carried = this.carriedAt(expression);
        if (carried.length && this.reportBlind(node.tag, expression, carried)) continue;
        const signature = this.signatureOf(call);
        if (this.checker.isUnknownSignature(signature)) continue;
        this.sink(expression, this.facts.parameterType(signature, index), `the compiler cannot see the code of "${this.shortText(node.tag)}"`);
      }
      return;
    }
    const seen = new Set<string>();
    for (const fn of fns) {
      if (seen.has(keyOf(fn))) continue;
      seen.add(keyOf(fn));
      const entry = this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) {
        const input = handed.find((one) => one.index === slot.index);
        if (!input) continue;
        let value = this.resolve(input.expression);
        for (const segment of slot.path) {
          if (value.why && !value.targets.length) break;
          value = this.memberOf(value, segment, input.expression, undefined);
        }
        if (value.targets.length) this.addSpread(value.targets, slot, entry!, node, undefined, true);
      }
      // A parameter typed by what it reads selects that; one typed any is TACTIQL1160 (see `spreadEach`).
      for (const { index, expression } of handed) {
        const last = fn.parameters.at(-1);
        const parameter = fn.parameters[index] ?? (last?.dotDotDotToken ? last : undefined);
        if (parameter?.dotDotDotToken) {
          this.restOfTag(node, fn, parameter, expression);
          continue;
        }
        if (!parameter || entry?.slots.some((slot) => slot.index === index)) continue;
        const declared = this.constraintOf(this.typeAt(parameter));
        if (declared.flags & this.host.backend.sync.TypeFlags.Any && fn.body) {
          if (this.carriedAt(expression).length) this.anyParameter({ node: call, fn, entry }, index, expression);
          continue;
        }
        if (this.facts.direct(this.withoutNullish(declared)).length || this.isLoose(declared)) continue;
        if (this.carriedAt(expression).length) this.sink(expression, declared, undefined);
      }
    }
  }

  /**
   * A substitution a tag takes through its rest parameter (`(strings, ...values: { text: string }[])`): what its type
   * names is selected; typed so it does not say (any, unknown, a type parameter), TACTIQL1001. (Typed with a schema type:
   * TACTIQL1001 where the function reads its items, see `sinkInput`.)
   */
  private restOfTag(node: Ast.TaggedTemplateExpression, fn: FnNode, parameter: Ast.ParameterDeclaration, expression: Ast.Expression): void {
    const { TypeFlags } = this.host.backend.sync;
    if (!fn.body || !this.carriedAt(expression).length) return;
    const list = this.withoutNullish(this.typeAt(parameter));
    const item = this.facts.isArray(list) ? this.facts.typeArguments(list)[0] : undefined;
    if (item && this.facts.direct(this.withoutNullish(item)).length) return;
    if (item && !(item.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) && !this.isLoose(item) && !(parameter.type && this.namesTypeParameter(parameter.type, fn))) {
      this.sink(expression, item, undefined);
      return;
    }
    const name = parameter.name.getText(parameter.getSourceFile());
    this.report('error', codes.untraceable, expression,
      `Cannot tell what "${this.shortText(node.tag)}" reads of "${this.shortText(expression)}": it takes it through its rest parameter "${name}", whose items the compiler does not follow, ` +
        `and their type${parameter.type ? ` (${parameter.type.getText(parameter.getSourceFile())})` : ''} does not say. Hand it the values it reads (\`...\${todo.text}\`), ` +
        `or type "${name}" with the fields it reads (...${name}: { text: string }[]).`, { recipe: 'type-the-rest' });
  }

  /**
   * TACTIQL1055 for `fn.bind(thisArg, todo)`: schema data bound to a function's parameters,
   * which a call of what `bind` returns passes on where the compiler does not follow it.
   * Written in a function that calls `fn`, the call is followed.
   */
  protected bindsData(call: Ast.CallExpression): boolean {
    const member = this.calleeMember(call.expression);
    if (member?.name !== 'bind' || call.arguments.length < 2) return false;
    const declaration = this.symbolAt(member.nameNode)?.declarations[0];
    if (!declaration || !isExternalPath(declaration.path)) return false;
    const bound = call.arguments.slice(1);
    const data = bound.find((argument) => argument.kind !== this.kind.SpreadElement && this.carriedAt(argument).length > 0);
    if (!data) return false;
    // Called where it is made, or held in a \`const\` only called: each call is followed (\`spreadInvoked\`).
    if (this.followedFunctions(member.receiver) && this.boundOnlyCalled(call)) return false;
    const fn = this.text(member.receiver);
    const held = this.skipOuterUp(call.parent);
    const name = held.kind === this.kind.VariableDeclaration && (held as Ast.VariableDeclaration).name.kind === this.kind.Identifier
      ? this.text((held as Ast.VariableDeclaration).name) : 'run';
    const args = bound.map((argument) => this.text(argument)).join(', ');
    this.report('error', codes.callbackUnbound, call,
      `"${this.text(data)}" is schema data bound to "${fn}" with .bind(), which the compiler does not follow into the function a call of what it returns runs, ` +
      `so what "${fn}" reads of it cannot be added to the query. Call "${fn}" with it in a function written here: const ${name} = () => ${fn}(${args}).`,
      { recipe: 'bind-in-function' });
    return true;
  }

  /**
   * Whether what a `.bind()` returns is only called: where it is made (`f.bind(self, a)()`), or held in a `const` whose
   * every use in its module is a call (`const g = f.bind(self, a); g()`), so `spreadInvoked` follows each call.
   */
  private boundOnlyCalled(bind: Ast.CallExpression): boolean {
    const k = this.kind;
    const called = (node: Ast.Node) => {
      let outer = node;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      return outer.parent?.kind === k.CallExpression && same(this.skipOuter((outer.parent as Ast.CallExpression).expression), node);
    };
    if (called(bind)) return true;
    const held = this.skipOuterUp(bind.parent);
    if (held.kind !== k.VariableDeclaration) return false;
    const name = (held as Ast.VariableDeclaration).name;
    if (name.kind !== k.Identifier || !this.isConstName(name) || !same(this.skipOuter((held as Ast.VariableDeclaration).initializer!), bind)) return false;
    const uses = this.usesOf(name as Ast.Identifier);
    return uses.every((use) => use.getSourceFile().fileName === this.file && called(use));
  }
}
