/**
 * The fragments a JSX element spreads on its props (`spreadsForTag`), and arguments whose types are erased.
 */
import type { CallLike, FnNode, Input } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { followedFunctions, functionsCalled, hasOwnThis, mayBeProjectFunction } from '../callbacks/function-values.ts';
import { calleeMember, isCallLike, isFunctionLiteral, isWrapper, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { anyParameter, checkErasedArgument, mayEraseInput } from '../positions/erased-types.ts';
import { addSpread, spreadItems } from './returned-items.ts';
import { constraintOf, withoutNullish } from '../callbacks/expected-types.ts';
import { declarationOf, prefetchTypes, signatureOf, symbolAt, typeAt } from '../checker-access.ts';
import { listItemTypes, unionMembers } from '../packages/row-types.ts';
import { tagInputs } from './call-spreads.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { mayHoldSchema } from '../callbacks/passed-through.ts';
import { reportUnresolved } from '../callbacks/called-values.ts';
import { reportBlind } from '../callbacks/unseen-code.ts';
import { sink } from '../packages/sinks.ts';
import { shortText } from '../provenance.ts';
import { resolve } from '../resolution/traced-values.ts';
import { memberOf } from '../resolution/member-types.ts';
import { isLoose } from '../packages/selected-types.ts';
import { namesTypeParameter } from '../packages/keyed-callbacks.ts';
import { skipOuterUp } from '../bindings/container-puts.ts';
import { isConstName } from '../bindings/assignments.ts';
import { usesOf } from '../argument-sites.ts';

export function checkErasedArguments(mod: ModuleAnalysis, node: CallLike, fn: FnNode, inputs: readonly Input[]): void {
  const k = mod.kind;
  const shift = hasOwnThis(mod, fn) ? 1 : 0;
  if (isCallLike(mod, node) && node.arguments?.some((arg) => arg.kind === k.SpreadElement)) {
    // A spread can pass callbacks in a tuple or a list. A list made by a
    // function has no elements to inspect here, but it has an item type.
    let index = shift;
    for (const arg of node.arguments) {
      if (arg.kind !== k.SpreadElement) {
        checkErasedArgument(mod, node, fn, arg, index++);
        continue;
      }
      const list = (arg as Ast.SpreadElement).expression;
      const items = spreadItems(mod, list);
      if (items) {
        for (const item of items) checkErasedArgument(mod, node, fn, item, index++);
      } else {
        const type = constraintOf(mod, withoutNullish(mod, typeAt(mod, list)));
        let after = index;
        for (const member of unionMembers(mod, [type])) {
          if (mod.checker.isTupleType(member)) {
            let at = index;
            for (const item of listItemTypes(mod, member)) checkErasedArgument(mod, node, fn, list, at++, undefined, item);
            after = Math.max(after, at);
          } else {
            // A spread of unknown length goes into a rest parameter.
            for (const item of spreadElementTypes(mod, member)) checkErasedArgument(mod, node, fn, list, index, undefined, item);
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
      if (parameter && mayEraseInput(mod, parameter, expression)) parameters.add(parameter);
    }
    if (parameters.size > 1) prefetchTypes(mod, [...parameters]);
  }
  for (const input of inputs) checkErasedArgument(mod, node, fn, input.expression, input.index + shift, input.name);
  if (!isCallLike(mod, node)) return;
  // callInputs takes object literals apart and leaves function literals to
  // the callback analysis. Check those and the members it does not list.
  node.arguments?.forEach((argument, at) => {
    const index = at + shift;
    if (isFunctionLiteral(mod, argument)) checkErasedArgument(mod, node, fn, argument, index);
    const literal = skipOuter(mod, argument);
    if (literal.kind === k.ObjectLiteralExpression && (literal as Ast.ObjectLiteralExpression).properties.some((p) =>
      p.kind === k.MethodDeclaration || p.kind === k.GetAccessor)) checkErasedArgument(mod, node, fn, argument, index);
  });
}

/** What a spread of an iterable yields. The value a generator returns
 * with done: true never becomes an argument. */
function spreadElementTypes(mod: ModuleAnalysis, type: Sync.Type): Sync.Type[] {
  if (mod.facts.isList(type)) return listItemTypes(mod, type);
  const iterator = mod.checker.getPropertiesOfType(type).find((p) => /^__@iterator\b/.test(p.name));
  if (!iterator) return [];
  const returns = (method: Sync.Type) =>
    unionMembers(mod, mod.facts.callSignaturesOf(method).map((s) => mod.checker.getReturnTypeOfSignature(s)));
  const items: Sync.Type[] = [];
  for (const object of returns(mod.facts.typesOfSymbols([iterator])[0]!)) {
    const next = mod.facts.propertyType(object, 'next');
    if (!next) continue;
    for (const result of returns(next)) {
      const done = mod.facts.propertyType(result, 'done');
      if (done?.isBooleanLiteralType() && done.value) continue;
      const value = mod.facts.propertyType(result, 'value');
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
export function spreadsForTag(mod: ModuleAnalysis, node: Ast.TaggedTemplateExpression): void {
  const k = mod.kind;
  const values = tagInputs(mod, node);
  // Substitution `n` is argument `n + 1`: the strings come first.
  const handed = values.flatMap((expression, at) =>
    carriedAt(mod, expression).length > 0 || mayHoldSchema(mod, expression) ? [{ index: at + 1, expression }] : []);
  if (!handed.length) return;
  const call = node as unknown as CallLike;
  const found = functionsCalled(mod, node.tag);
  const fns = [...found.fns];
  let unknown = found.unknown;
  for (const param of found.params) {
    const binders = mod.host.bindersOf(param.fn, param.index, param.path);
    fns.push(...binders.fns);
    unknown ??= binders.unknown ?? (binders.overflow ? node.tag : undefined);
  }
  // A binding declared without a value (`declare const tag: Tag`): what its type says, as for a call (see `spreadCallees`).
  const bare = skipOuter(mod, node.tag);
  const declaration = bare.kind === k.Identifier ? declarationOf(mod, bare) : undefined;
  if (unknown && same(skipOuter(mod, unknown), bare) && !fns.length && !found.params.length &&
      declaration?.kind === k.VariableDeclaration && !(declaration as Ast.VariableDeclaration).initializer) unknown = undefined;
  if (unknown && !mayBeProjectFunction(mod, node.tag)) unknown = undefined;
  if (unknown) {
    reportUnresolved(mod, node, unknown);
    return;
  }
  if (!fns.length) {
    // A library's tag, or a value of a function type: what its type says each parameter takes.
    for (const { index, expression } of handed) {
      const carried = carriedAt(mod, expression);
      if (carried.length && reportBlind(mod, node.tag, expression, carried)) continue;
      const signature = signatureOf(mod, call);
      if (mod.checker.isUnknownSignature(signature)) continue;
      sink(mod, expression, mod.facts.parameterType(signature, index), `the compiler cannot see the code of "${shortText(mod, node.tag)}"`);
    }
    return;
  }
  const seen = new Set<string>();
  for (const fn of fns) {
    if (seen.has(keyOf(fn))) continue;
    seen.add(keyOf(fn));
    const entry = mod.host.entryFor(fn);
    for (const slot of entry?.slots ?? []) {
      const input = handed.find((one) => one.index === slot.index);
      if (!input) continue;
      let value = resolve(mod, input.expression);
      for (const segment of slot.path) {
        if (value.why && !value.targets.length) break;
        value = memberOf(mod, value, segment, input.expression, undefined);
      }
      if (value.targets.length) addSpread(mod, value.targets, slot, entry!, node, undefined, true);
    }
    // A parameter typed by what it reads selects that; one typed any is TACTIQL1160 (see `spreadEach`).
    for (const { index, expression } of handed) {
      const last = fn.parameters.at(-1);
      const parameter = fn.parameters[index] ?? (last?.dotDotDotToken ? last : undefined);
      if (parameter?.dotDotDotToken) {
        restOfTag(mod, node, fn, parameter, expression);
        continue;
      }
      if (!parameter || entry?.slots.some((slot) => slot.index === index)) continue;
      const declared = constraintOf(mod, typeAt(mod, parameter));
      if (declared.flags & mod.host.backend.sync.TypeFlags.Any && fn.body) {
        if (carriedAt(mod, expression).length) anyParameter(mod, { node: call, fn, entry }, index, expression);
        continue;
      }
      if (mod.facts.direct(withoutNullish(mod, declared)).length || isLoose(mod, declared)) continue;
      if (carriedAt(mod, expression).length) sink(mod, expression, declared, undefined);
    }
  }
}

/**
 * A substitution a tag takes through its rest parameter (`(strings, ...values: { text: string }[])`): what its type
 * names is selected; typed so it does not say (any, unknown, a type parameter), TACTIQL1001. (Typed with a schema type:
 * TACTIQL1001 where the function reads its items, see `sinkInput`.)
 */
function restOfTag(mod: ModuleAnalysis, node: Ast.TaggedTemplateExpression, fn: FnNode, parameter: Ast.ParameterDeclaration, expression: Ast.Expression): void {
  const { TypeFlags } = mod.host.backend.sync;
  if (!fn.body || !carriedAt(mod, expression).length) return;
  const list = withoutNullish(mod, typeAt(mod, parameter));
  const item = mod.facts.isArray(list) ? mod.facts.typeArguments(list)[0] : undefined;
  if (item && mod.facts.direct(withoutNullish(mod, item)).length) return;
  if (item && !(item.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) && !isLoose(mod, item) && !(parameter.type && namesTypeParameter(mod, parameter.type, fn))) {
    sink(mod, expression, item, undefined);
    return;
  }
  const name = parameter.name.getText(parameter.getSourceFile());
  reportAt(mod, 'error', codes.untraceable, expression,
    `Cannot tell what "${shortText(mod, node.tag)}" reads of "${shortText(mod, expression)}": it takes it through its rest parameter "${name}", whose items the compiler does not follow, ` +
      `and their type${parameter.type ? ` (${parameter.type.getText(parameter.getSourceFile())})` : ''} does not say. Hand it the values it reads (\`...\${todo.text}\`), ` +
      `or type "${name}" with the fields it reads (...${name}: { text: string }[]).`, { recipe: 'type-the-rest' });
}

/**
 * TACTIQL1055 for `fn.bind(thisArg, todo)`: schema data bound to a function's parameters,
 * which a call of what `bind` returns passes on where the compiler does not follow it.
 * Written in a function that calls `fn`, the call is followed.
 */
export function bindsData(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  const member = calleeMember(mod, call.expression);
  if (member?.name !== 'bind' || call.arguments.length < 2) return false;
  const declaration = symbolAt(mod, member.nameNode)?.declarations[0];
  if (!declaration || !isExternalPath(declaration.path)) return false;
  const bound = call.arguments.slice(1);
  const data = bound.find((argument) => argument.kind !== mod.kind.SpreadElement && carriedAt(mod, argument).length > 0);
  if (!data) return false;
  // Called where it is made, or held in a \`const\` only called: each call is followed (\`spreadInvoked\`).
  if (followedFunctions(mod, member.receiver) && boundOnlyCalled(mod, call)) return false;
  const fn = textOf(mod, member.receiver);
  const held = skipOuterUp(mod, call.parent);
  const name = held.kind === mod.kind.VariableDeclaration && (held as Ast.VariableDeclaration).name.kind === mod.kind.Identifier
    ? textOf(mod, (held as Ast.VariableDeclaration).name) : 'run';
  const args = bound.map((argument) => textOf(mod, argument)).join(', ');
  reportAt(mod, 'error', codes.callbackUnbound, call,
    `"${textOf(mod, data)}" is schema data bound to "${fn}" with .bind(), which the compiler does not follow into the function a call of what it returns runs, ` +
    `so what "${fn}" reads of it cannot be added to the query. Call "${fn}" with it in a function written here: const ${name} = () => ${fn}(${args}).`,
    { recipe: 'bind-in-function' });
  return true;
}

/**
 * Whether what a `.bind()` returns is only called: where it is made (`f.bind(self, a)()`), or held in a `const` whose
 * every use in its module is a call (`const g = f.bind(self, a); g()`), so `spreadInvoked` follows each call.
 */
function boundOnlyCalled(mod: ModuleAnalysis, bind: Ast.CallExpression): boolean {
  const k = mod.kind;
  const called = (node: Ast.Node) => {
    let outer = node;
    while (outer.parent && isWrapper(mod, outer.parent)) outer = outer.parent;
    return outer.parent?.kind === k.CallExpression && same(skipOuter(mod, (outer.parent as Ast.CallExpression).expression), node);
  };
  if (called(bind)) return true;
  const held = skipOuterUp(mod, bind.parent);
  if (held.kind !== k.VariableDeclaration) return false;
  const name = (held as Ast.VariableDeclaration).name;
  if (name.kind !== k.Identifier || !isConstName(mod, name) || !same(skipOuter(mod, (held as Ast.VariableDeclaration).initializer!), bind)) return false;
  const uses = usesOf(mod, name as Ast.Identifier);
  return uses.every((use) => use.getSourceFile().fileName === mod.file && called(use));
}

